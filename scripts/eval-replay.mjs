#!/usr/bin/env node
/**
 * Replay memory-effects evaluation (#38).
 *
 * Copies the current memory stores into a frozen snapshot, runs each task with
 * memory injected and with memory disabled in isolated temporary directories,
 * and writes a Markdown report under dreams/ without mutating live entries.
 * Model calls happen only when the user explicitly runs this script.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_VERSION = 1;
const MEMORY_STORE_PATHS = ["profile/entries", "global/entries", "domains"];
const HOST_SCOPED_SIDECAR_PATTERN = /^(?:provenance|usage)(?:-[a-z0-9-]+)?\.json$/;
const hostSlug = (host = hostname()) => host.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
const hostScopedName = (base, ext, host = hostname()) => `${base}-${hostSlug(host)}${ext}`;
const MEMORY_CATEGORIES = new Set([
  "preference",
  "architecture",
  "decision",
  "convention",
  "gotcha",
  "workflow",
]);
const SOURCE_AGENT_FILES = ["auth.json", "models.json", "models-store.json"];

const USAGE = `Usage: node scripts/eval-replay.mjs [options]

Runs replay memory-effects evaluation: each task runs once with memory on and
once with memory off, then writes a Markdown report outside the memory stores.
Only running this command triggers model calls.

Options:
  --model <provider/id>       Model passed to pi (required unless --runner)
  --thinking <level>          Optional pi thinking level
  --tasks <path>              Task fixture (default: eval/replay/tasks.json)
  --data-dir <dir>            Memory data directory (default: ~/.pi/agent/dual-mem)
  --source-agent-dir <dir>    Pi agent dir for auth/models (default: ~/.pi/agent)
  --project-root <dir>        Project root used for project identity (default: cwd)
  --out <path>                Report path (default: <data-dir>/dreams/replay-<date>.md)
  --snapshot <dir>            Use an existing frozen snapshot directory
  --save-snapshot <dir>       Freeze live memory stores into <dir> and use it
  --snapshot-only             With --save-snapshot: only create the snapshot and exit
  --runner <path>             Test runner: node <path> <request.json> -> JSON result
  --timeout <ms>              Per-task timeout (default: 180000)
  --help                      Show this help

Snapshot format: <dir>/manifest.json + <dir>/data/{global/entries,domains,provenance-*.json,usage-*.json}
Report format: Markdown with per-task memory on/off results, token usage, and retrieval hits.`;

function fail(message, code = 2) {
  console.error(message);
  process.exit(code);
}

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

function parseArgs(argv) {
  const options = {
    tasks: resolve(process.cwd(), "eval/replay/tasks.json"),
    dataDir: resolve(homedir(), ".pi/agent/dual-mem"),
    sourceAgentDir: resolve(homedir(), ".pi/agent"),
    projectRoot: process.cwd(),
    out: undefined,
    model: undefined,
    thinking: undefined,
    snapshot: undefined,
    saveSnapshot: undefined,
    snapshotOnly: false,
    runner: undefined,
    timeout: 180000,
  };
  const valueFlags = new Map([
    ["--tasks", "tasks"],
    ["--data-dir", "dataDir"],
    ["--source-agent-dir", "sourceAgentDir"],
    ["--project-root", "projectRoot"],
    ["--out", "out"],
    ["--model", "model"],
    ["--thinking", "thinking"],
    ["--snapshot", "snapshot"],
    ["--save-snapshot", "saveSnapshot"],
    ["--runner", "runner"],
    ["--timeout", "timeoutRaw"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    if (arg === "--snapshot-only") {
      options.snapshotOnly = true;
      continue;
    }
    const key = valueFlags.get(arg);
    if (key === undefined) fail(`Unknown option: ${arg}\n\n${USAGE}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) fail(`${arg} requires a value`);
    options[key] = value;
    index += 1;
  }
  for (const key of [
    "tasks",
    "dataDir",
    "sourceAgentDir",
    "projectRoot",
    "out",
    "snapshot",
    "saveSnapshot",
    "runner",
  ]) {
    if (options[key] === undefined) continue;
    options[key] = resolve(process.cwd(), expandHome(options[key]));
  }
  if (options.timeoutRaw !== undefined) {
    options.timeout = parseTimeout(options.timeoutRaw);
  }
  return options;
}

function parseTimeout(value) {
  if (value === undefined) return 180000;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) fail(`Invalid --timeout value: ${value}`);
  return parsed;
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function validateStringArray(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === "")) {
    throw new Error(`${label} must be an array of non-empty strings`);
  }
  return value;
}

export function validateTasksDocument(document, sourcePath) {
  if (!isObject(document)) throw new Error(`Task fixture must be a JSON object: ${sourcePath}`);
  if (document.schemaVersion !== 1) throw new Error("Task fixture schemaVersion must be 1");
  if (!Array.isArray(document.tasks) || document.tasks.length === 0) {
    throw new Error("Task fixture must contain at least one task");
  }
  const ids = new Set();
  return document.tasks.map((task, index) => {
    if (!isObject(task)) throw new Error(`tasks[${index}] must be an object`);
    const id = requireString(task.id, `tasks[${index}].id`);
    if (ids.has(id)) throw new Error(`Duplicate task id: ${id}`);
    ids.add(id);
    const prompt = requireString(task.prompt, `tasks[${index}].prompt`);
    const expectedEntries = validateStringArray(
      task.expectedEntries,
      `tasks[${index}].expectedEntries`,
    );
    const expect = isObject(task.expect) ? task.expect : {};
    const checks = {
      containsAll: validateStringArray(expect.containsAll, `tasks[${index}].expect.containsAll`),
      containsAny: validateStringArray(expect.containsAny, `tasks[${index}].expect.containsAny`),
      notContains: validateStringArray(expect.notContains, `tasks[${index}].expect.notContains`),
    };
    const seeds = Array.isArray(task.seed) ? task.seed : [];
    const validatedSeeds = seeds.map((seed, seedIndex) => {
      if (!isObject(seed)) throw new Error(`tasks[${index}].seed[${seedIndex}] must be an object`);
      const location = requireString(seed.location, `tasks[${index}].seed[${seedIndex}].location`);
      if (location !== "global" && location !== "self" && !location.startsWith("shared:")) {
        throw new Error(`Unsupported seed location: ${location}`);
      }
      const type = requireString(seed.type, `tasks[${index}].seed[${seedIndex}].type`);
      if (!MEMORY_CATEGORIES.has(type)) throw new Error(`Unknown seed category: ${type}`);
      const description =
        seed.description === undefined
          ? undefined
          : requireString(seed.description, `tasks[${index}].seed[${seedIndex}].description`);
      return {
        location,
        name: requireString(seed.name, `tasks[${index}].seed[${seedIndex}].name`),
        description,
        type,
        body: requireString(seed.body, `tasks[${index}].seed[${seedIndex}].body`),
      };
    });
    return {
      id,
      category: typeof task.category === "string" ? task.category : undefined,
      prompt,
      expectedEntries,
      expect: checks,
      seed: validatedSeeds,
    };
  });
}

async function readJson(path, label) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(
      `Cannot read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function posixPath(value) {
  return value.split(sep).join("/").replaceAll("\\", "/");
}

export function normalizeRemoteUrl(raw) {
  const value = raw.trim();
  if (value === "") return undefined;
  if (value.toLowerCase().startsWith("file:")) return undefined;
  if (value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) return undefined;
  if (value.startsWith("~/") || value.startsWith("~\\")) return undefined;
  if (value.startsWith("\\\\")) return undefined;
  if (/^[a-zA-Z]:[\\/]/.test(value)) return undefined;
  const clean = (path) => {
    let cleaned = path.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
    if (cleaned.toLowerCase().endsWith(".git")) cleaned = cleaned.slice(0, -4);
    return cleaned.replace(/\/+$/, "");
  };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    const scp = /^(?:[^@/]+@)?([^:/]+)(?::(\d+))?:(.+)$/.exec(value);
    if (!scp) return undefined;
    const host = (scp[1] ?? "").toLowerCase();
    const port = scp[2] === undefined ? "" : `:${scp[2]}`;
    const path = clean(scp[3] ?? "");
    if (host === "" || path === "") return undefined;
    return `${host}${port}/${path}`;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (parsed.protocol === "file:") return undefined;
  const host = parsed.hostname.toLowerCase();
  if (host === "") return undefined;
  const port = parsed.port === "" ? "" : `:${parsed.port}`;
  const path = clean(parsed.pathname);
  if (path === "") return undefined;
  return `${host}${port}/${path}`;
}

export function encodeProjectKey(key, platform = process.platform) {
  let encoded = key.replace(/[\\/]/g, "__");
  encoded = Array.from(encoded, (char) =>
    char.charCodeAt(0) < 32 || '<>:"|?*'.includes(char) ? "_" : char,
  ).join("");
  encoded = encoded.replace(/[. ]+$/g, "");
  if (platform === "win32") {
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(encoded)) encoded = `_${encoded}`;
  }
  if (encoded === "") encoded = "_";
  if (Buffer.byteLength(encoded, "utf8") > 200) {
    let bytes = 0;
    let truncated = "";
    for (const char of encoded) {
      const charBytes = Buffer.byteLength(char, "utf8");
      if (bytes + charBytes > 191) break;
      bytes += charBytes;
      truncated += char;
    }
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
    encoded = `${truncated}-${hash}`;
  }
  return encoded;
}

function gitOutput(args, cwd) {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  });
  if (result.status !== 0) return undefined;
  return result.stdout;
}

async function resolveProjectKey(projectRoot, sourceAgentDir) {
  let config = {};
  const configPath = join(sourceAgentDir, "pi-dual-mem.json");
  if (existsSync(configPath)) {
    try {
      config = await readJson(configPath, "user config");
    } catch {
      config = {};
    }
  }
  let root;
  let derived;
  const gitRoot = gitOutput(["rev-parse", "--show-toplevel"], projectRoot)?.trim();
  if (gitRoot) {
    root = gitRoot;
    const remotesText = gitOutput(["config", "--get-regexp", "^remote\\..*\\.url$"], root) ?? "";
    const remotes = [];
    for (const line of remotesText.split(/\r?\n/)) {
      if (line.trim() === "") continue;
      const match = /^remote\.(.+)\.url\s+(.*)$/.exec(line);
      if (match?.[1] && match[2]) remotes.push({ name: match[1], url: match[2] });
    }
    remotes.sort((left, right) => {
      if (left.name === "origin" && right.name !== "origin") return -1;
      if (right.name === "origin" && left.name !== "origin") return 1;
      return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
    });
    for (const remote of remotes) {
      const normalized = normalizeRemoteUrl(remote.url);
      if (normalized !== undefined) {
        derived = normalized;
        break;
      }
    }
  }
  if (root === undefined) {
    root = await realpath(projectRoot).catch(() => resolve(projectRoot));
  }
  if (derived === undefined) {
    const posix = posixPath(root).replace(/^\/+/, "");
    derived = `local/${posix}`;
  }
  const override =
    typeof config.projectKey === "string" && config.projectKey.trim() !== ""
      ? config.projectKey.trim()
      : undefined;
  const key = override ?? derived;
  const alias =
    isObject(config.projectAliases) && typeof config.projectAliases[key] === "string"
      ? config.projectAliases[key]
      : undefined;
  return { key: alias ?? key, root };
}

function seedEntriesDir(dataDir, location, projectKey) {
  if (location === "global") return join(dataDir, "global", "entries");
  if (location === "self")
    return join(dataDir, "domains", "self", encodeProjectKey(projectKey), "entries");
  if (location.startsWith("shared:")) {
    const name = location.slice("shared:".length);
    return join(dataDir, "domains", "shared", name, "entries");
  }
  throw new Error(`Unsupported seed location: ${location}`);
}

function singleLine(value) {
  return String(value).replace(/\s+/g, " ").trim();
}

function slugify(value) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug === "" ? "entry" : slug;
}

function serializeSeedEntry(seed, now) {
  const lines = ["---", `name: ${singleLine(seed.name)}`];
  if (seed.description !== undefined) lines.push(`description: ${singleLine(seed.description)}`);
  lines.push(`type: ${seed.type}`);
  lines.push(`created: ${now}`);
  lines.push(`modified: ${now}`);
  lines.push("---");
  const body = String(seed.body).replace(/\n+$/, "");
  return `${lines.join("\n")}\n\n${body}\n`;
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function walkFiles(root, current = root) {
  let entries;
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(root, full)));
    else if (entry.isFile()) files.push(relative(root, full));
  }
  return files;
}

async function hashSnapshotData(dataDir) {
  const files = await walkFiles(dataDir);
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(posixPath(file));
    hash.update("\0");
    hash.update(await readFile(join(dataDir, file)));
    hash.update("\0");
  }
  return { hash: hash.digest("hex"), files: files.length };
}

async function createSnapshot(sourceDataDir, snapshotDir, meta) {
  if (await pathExists(snapshotDir)) {
    const existing = await readdir(snapshotDir);
    if (existing.length > 0) throw new Error(`Snapshot directory is not empty: ${snapshotDir}`);
  } else {
    await mkdir(snapshotDir, { recursive: true });
  }
  const dataDir = join(snapshotDir, "data");
  await mkdir(dataDir, { recursive: true });
  for (const rel of MEMORY_STORE_PATHS) {
    const source = join(sourceDataDir, rel);
    if (await pathExists(source)) {
      const destination = join(dataDir, rel);
      await mkdir(dirname(destination), { recursive: true });
      await cp(source, destination, { recursive: true });
    }
  }
  const sourceEntries = await readdir(sourceDataDir, { withFileTypes: true }).catch(() => []);
  for (const entry of sourceEntries) {
    if (!entry.isFile()) continue;
    if (entry.name.includes(".sync-conflict-")) continue;
    if (!HOST_SCOPED_SIDECAR_PATTERN.test(entry.name)) continue;
    await cp(join(sourceDataDir, entry.name), join(dataDir, entry.name), { recursive: true });
  }
  const { hash, files } = await hashSnapshotData(dataDir);
  const manifest = {
    schemaVersion: SNAPSHOT_VERSION,
    createdAt: new Date().toISOString(),
    sourceDataDir,
    ...meta,
    hash,
    files,
  };
  await writeFile(
    join(snapshotDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return manifest;
}

async function loadSnapshot(snapshotDir) {
  const manifestPath = join(snapshotDir, "manifest.json");
  const manifest = await readJson(manifestPath, "snapshot manifest");
  if (
    !isObject(manifest) ||
    manifest.schemaVersion !== SNAPSHOT_VERSION ||
    typeof manifest.hash !== "string"
  ) {
    throw new Error(`Unsupported snapshot manifest: ${manifestPath}`);
  }
  const dataDir = join(snapshotDir, "data");
  const { hash } = await hashSnapshotData(dataDir);
  if (hash !== manifest.hash) throw new Error(`Snapshot hash mismatch for ${snapshotDir}`);
  return manifest;
}

async function restoreSnapshot(snapshotDir, destinationDataDir) {
  await mkdir(destinationDataDir, { recursive: true });
  const sourceDataDir = join(snapshotDir, "data");
  if (!(await pathExists(sourceDataDir))) return;
  const entries = await readdir(sourceDataDir);
  for (const entry of entries) {
    await cp(join(sourceDataDir, entry), join(destinationDataDir, entry), { recursive: true });
  }
}

async function applyTaskSeeds(dataDir, task, projectKey) {
  if (task.seed.length === 0) return;
  const provenancePath = join(dataDir, hostScopedName("provenance", ".json"));
  let provenance = { version: 1, entries: {} };
  if (await pathExists(provenancePath)) {
    const parsed = await readJson(provenancePath, "provenance sidecar");
    if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.entries)) {
      throw new Error(`Cannot apply replay seeds: invalid provenance sidecar at ${provenancePath}`);
    }
    provenance = parsed;
  }
  const now = new Date().toISOString();
  for (const [index, seed] of task.seed.entries()) {
    const entriesDir = seedEntriesDir(dataDir, seed.location, projectKey);
    await mkdir(entriesDir, { recursive: true });
    const fileName = `replay-${index + 1}-${slugify(seed.name)}.md`;
    await writeFile(join(entriesDir, fileName), serializeSeedEntry(seed, now), "utf8");
    const rel = posixPath(relative(dataDir, entriesDir));
    const key = rel === "" ? seed.name : `${rel}/${seed.name}`;
    provenance.entries[key] = { level: "manual", source: "confirm", createdAt: now };
  }
  await writeFile(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
}

export function normalizeUsage(usage) {
  if (!isObject(usage)) return null;
  const number = (key) =>
    typeof usage[key] === "number" && Number.isFinite(usage[key]) ? usage[key] : null;
  const normalized = {
    inputTokens: number("input") ?? number("inputTokens"),
    outputTokens: number("output") ?? number("outputTokens"),
    cacheReadTokens: number("cacheRead") ?? number("cacheReadTokens"),
    cacheWriteTokens: number("cacheWrite") ?? number("cacheWriteTokens"),
    totalTokens: number("totalTokens") ?? number("total"),
  };
  if (Object.values(normalized).every((value) => value === null)) return null;
  return normalized;
}

function extractAssistantText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      isObject(block) && block.type === "text" && typeof block.text === "string" ? block.text : "",
    )
    .join("");
}

export function parsePiOutput(stdout) {
  let lastAssistant;
  let lastUsage;
  let lastError;
  for (const raw of String(stdout).split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(event)) continue;
    if (event.type === "message_update" && event.usage !== undefined) lastUsage = event.usage;
    if (
      event.type === "message_end" &&
      isObject(event.message) &&
      event.message.role === "assistant"
    ) {
      lastAssistant = event.message;
      if (event.message.usage !== undefined) lastUsage = event.message.usage;
    }
    if (event.type === "error" && typeof event.error === "string") lastError = event.error;
  }
  return {
    text: lastAssistant ? extractAssistantText(lastAssistant) : "",
    usage: normalizeUsage(lastAssistant?.usage ?? lastUsage),
    stopReason: lastAssistant?.stopReason ?? null,
    errorMessage: lastAssistant?.errorMessage ?? lastError ?? null,
  };
}

export async function scanInjectedMemory(sessionDir) {
  const files = (await walkFiles(sessionDir)).filter((file) => file.endsWith(".jsonl"));
  const sections = new Map();
  for (const file of files) {
    const text = await readFile(join(sessionDir, file), "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line === "") continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isObject(entry)) continue;
      const message = isObject(entry.message) ? entry.message : undefined;
      const isSystem =
        entry.type === "system" ||
        entry.type === "system_message" ||
        message?.role === "system" ||
        "sections" in entry ||
        (message !== undefined && "sections" in message);
      if (!isSystem) continue;
      const source = message ?? entry;
      if (!isObject(source.sections)) continue;
      for (const [name, value] of Object.entries(source.sections)) {
        if (name !== "dual-mem-global" && name !== "dual-mem-domains") continue;
        if (typeof value === "string") sections.set(name, value);
        else if (value === null) sections.delete(name);
      }
    }
  }
  const injectedText = ["dual-mem-global", "dual-mem-domains"]
    .map((name) => sections.get(name))
    .filter((value) => typeof value === "string" && value !== "")
    .join("\n");
  return { text: injectedText, chars: injectedText.length, sessionFiles: files.length };
}

export function evaluateChecks(task, text) {
  const lower = text.toLowerCase();
  const missingAll = task.expect.containsAll.filter(
    (needle) => !lower.includes(needle.toLowerCase()),
  );
  const anyHit =
    task.expect.containsAny.length === 0 ||
    task.expect.containsAny.some((needle) => lower.includes(needle.toLowerCase()));
  const forbidden = task.expect.notContains.filter((needle) =>
    lower.includes(needle.toLowerCase()),
  );
  return {
    pass: text.trim() !== "" && missingAll.length === 0 && anyHit && forbidden.length === 0,
    missingAll,
    anyHit,
    forbidden,
  };
}

async function prepareRun({ task, snapshotDir, projectKey, runRoot, sourceAgentDir, useRunner }) {
  const dataDir = join(runRoot, "data");
  const agentDir = join(runRoot, "agent");
  const sessionDir = join(runRoot, "sessions");
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionDir, { recursive: true });
  await restoreSnapshot(snapshotDir, dataDir);
  await applyTaskSeeds(dataDir, task, projectKey);
  const config = {
    dataDir,
    writePolicy: { global: "off", domain: "off", project: "off" },
    curate: { heuristics: false },
  };
  await writeFile(
    join(agentDir, "pi-dual-mem.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );
  if (!useRunner) {
    for (const name of SOURCE_AGENT_FILES) {
      const source = join(sourceAgentDir, name);
      if (!(await pathExists(source))) continue;
      const destination = join(agentDir, name);
      await copyFile(source, destination);
      await chmod(destination, 0o600).catch(() => undefined);
    }
    await chmod(agentDir, 0o700).catch(() => undefined);
  }
  return { dataDir, agentDir, sessionDir };
}

export function buildPiArgs({ mode, task, model, thinking, agentDir, sessionDir, repoRoot }) {
  const args = [
    "--agent-dir",
    agentDir,
    "--session-dir",
    sessionDir,
    "--mode",
    "json",
    "--print",
    "--model",
    model,
    "--no-extensions",
    "--no-tools",
    "--no-mcp",
    "--no-skills",
    "--no-context-files",
    "--no-prompt-templates",
    "--no-themes",
    "--approve",
  ];
  if (mode === "on") args.push("--extension", join(repoRoot, "src", "index.ts"));
  if (thinking !== undefined) args.push("--thinking", thinking);
  args.push("--", task.prompt);
  return args;
}

async function runTask({
  task,
  mode,
  snapshotDir,
  projectKey,
  repoRoot,
  projectRoot,
  tempRoot,
  sourceAgentDir,
  model,
  thinking,
  timeout,
  runner,
  snapshotHash,
}) {
  const runRoot = join(tempRoot, `${slugify(task.id)}-${mode}`);
  await mkdir(runRoot, { recursive: true });
  try {
    const paths = await prepareRun({
      task,
      snapshotDir,
      projectKey,
      runRoot,
      sourceAgentDir,
      useRunner: runner !== undefined,
    });
    let output;
    if (runner !== undefined) {
      const requestPath = join(runRoot, "request.json");
      const request = {
        task,
        mode,
        prompt: task.prompt,
        projectRoot,
        repoRoot,
        projectKey,
        dataDir: paths.dataDir,
        agentDir: paths.agentDir,
        sessionDir: paths.sessionDir,
        model: model ?? null,
        thinking: thinking ?? null,
        snapshotHash,
      };
      await writeFile(requestPath, `${JSON.stringify(request, null, 2)}\n`, "utf8");
      const result = spawnSync(process.execPath, [runner, requestPath], {
        cwd: projectRoot,
        env: { ...process.env, PI_CODING_AGENT_DIR: paths.agentDir },
        encoding: "utf8",
        timeout,
        maxBuffer: 50 * 1024 * 1024,
        windowsHide: true,
      });
      if (result.error) throw new Error(`runner failed: ${result.error.message}`);
      if (result.status !== 0)
        throw new Error(
          `runner exited with status ${result.status}: ${String(result.stderr).trim().slice(0, 500)}`,
        );
      let parsed;
      try {
        parsed = JSON.parse(String(result.stdout).trim());
      } catch (error) {
        throw new Error(
          `runner returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      output = {
        text: typeof parsed.text === "string" ? parsed.text : "",
        usage: normalizeUsage(parsed.usage),
        stopReason: typeof parsed.stopReason === "string" ? parsed.stopReason : null,
        errorMessage: typeof parsed.errorMessage === "string" ? parsed.errorMessage : null,
      };
    } else {
      const args = buildPiArgs({
        mode,
        task,
        model,
        thinking,
        agentDir: paths.agentDir,
        sessionDir: paths.sessionDir,
        repoRoot,
      });
      const result = spawnSync("pi", args, {
        cwd: projectRoot,
        env: { ...process.env, PI_CODING_AGENT_DIR: paths.agentDir },
        encoding: "utf8",
        timeout,
        maxBuffer: 50 * 1024 * 1024,
        windowsHide: true,
      });
      if (result.error) throw new Error(`pi invocation failed: ${result.error.message}`);
      if (result.status !== 0)
        throw new Error(
          `pi exited with status ${result.status}: ${String(result.stderr).trim().slice(0, 500)}`,
        );
      output = parsePiOutput(result.stdout);
    }
    const injected = await scanInjectedMemory(paths.sessionDir);
    const retrievalHits = task.expectedEntries.filter((name) => injected.text.includes(name));
    const checks = evaluateChecks(task, output.text);
    const errorMessage =
      output.errorMessage ??
      (output.stopReason !== null && output.stopReason !== "stop"
        ? `stopReason=${output.stopReason}`
        : null);
    return {
      taskId: task.id,
      mode,
      pass: errorMessage === null && checks.pass,
      text: output.text,
      usage: output.usage,
      stopReason: output.stopReason,
      errorMessage,
      checks,
      injectedChars: injected.chars,
      sessionFiles: injected.sessionFiles,
      expectedEntries: task.expectedEntries,
      retrievalHits,
    };
  } catch (error) {
    return {
      taskId: task.id,
      mode,
      pass: false,
      text: "",
      usage: null,
      stopReason: null,
      errorMessage: error instanceof Error ? error.message : String(error),
      checks: { pass: false, missingAll: [], anyHit: false, forbidden: [] },
      injectedChars: 0,
      sessionFiles: 0,
      expectedEntries: task.expectedEntries,
      retrievalHits: [],
    };
  } finally {
    await rm(runRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function formatUsage(usage) {
  if (usage === null) return "n/a";
  const parts = [];
  if (usage.inputTokens !== null) parts.push(`in ${usage.inputTokens}`);
  if (usage.outputTokens !== null) parts.push(`out ${usage.outputTokens}`);
  if (usage.cacheReadTokens !== null) parts.push(`cache-read ${usage.cacheReadTokens}`);
  if (usage.cacheWriteTokens !== null) parts.push(`cache-write ${usage.cacheWriteTokens}`);
  if (usage.totalTokens !== null) parts.push(`total ${usage.totalTokens}`);
  return parts.length === 0 ? "n/a" : parts.join(" / ");
}

function sumUsage(results, field) {
  let total = 0;
  let seen = false;
  for (const result of results) {
    const value = result.usage?.[field];
    if (typeof value === "number") {
      total += value;
      seen = true;
    }
  }
  return seen ? total : null;
}

function formatHits(result) {
  if (result.expectedEntries.length === 0) return "0/0";
  const hits = result.retrievalHits.length;
  return `${hits}/${result.expectedEntries.length}${hits > 0 ? ` (${result.retrievalHits.join(", ")})` : ""}`;
}

function buildReport({
  generatedAt,
  model,
  thinking,
  tasksPath,
  dataDir,
  projectRoot,
  projectKey,
  snapshot,
  options,
  tasks,
  results,
  command,
}) {
  const onRuns = results.filter((result) => result.mode === "on");
  const offRuns = results.filter((result) => result.mode === "off");
  const onPassed = onRuns.filter((result) => result.pass).length;
  const offPassed = offRuns.filter((result) => result.pass).length;
  const expectedTotal = tasks.reduce((sum, task) => sum + task.expectedEntries.length, 0);
  const onHits = onRuns.reduce((sum, result) => sum + result.retrievalHits.length, 0);
  const lines = [
    "# Replay memory-effects report",
    "",
    `- generated: ${generatedAt}`,
    `- model: ${model ?? "n/a"}${thinking ? ` (thinking: ${thinking})` : ""}`,
    `- command: ${command}`,
    `- tasks: ${tasksPath}`,
    `- data dir: ${dataDir}`,
    `- project root: ${projectRoot}`,
    `- project key: ${projectKey}`,
    `- snapshot: ${snapshot.hash} (${snapshot.files} files, created ${snapshot.createdAt})`,
    `- live memory stores mutated: no (temporary copies only; report path: ${options.out ?? "default"})`,
    "",
    "## Summary",
    "",
    "| Metric | Memory on | Memory off |",
    "| --- | --- | --- |",
    `| tasks passed | ${onPassed}/${onRuns.length} | ${offPassed}/${offRuns.length} |`,
    `| input tokens | ${sumUsage(onRuns, "inputTokens") ?? "n/a"} | ${sumUsage(offRuns, "inputTokens") ?? "n/a"} |`,
    `| output tokens | ${sumUsage(onRuns, "outputTokens") ?? "n/a"} | ${sumUsage(offRuns, "outputTokens") ?? "n/a"} |`,
    `| total tokens | ${sumUsage(onRuns, "totalTokens") ?? "n/a"} | ${sumUsage(offRuns, "totalTokens") ?? "n/a"} |`,
    `| retrieval hits | ${onHits}/${expectedTotal} | 0/${expectedTotal} |`,
    "",
    "## Tasks",
    "",
    "| Task | Memory on | Memory off | On tokens | Off tokens | On retrieval hits |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const task of tasks) {
    const on = onRuns.find((result) => result.taskId === task.id);
    const off = offRuns.find((result) => result.taskId === task.id);
    const onStatus =
      on === undefined
        ? "missing"
        : on.errorMessage
          ? `error: ${on.errorMessage}`
          : on.pass
            ? "pass"
            : "fail";
    const offStatus =
      off === undefined
        ? "missing"
        : off.errorMessage
          ? `error: ${off.errorMessage}`
          : off.pass
            ? "pass"
            : "fail";
    lines.push(
      `| ${task.id} | ${onStatus} | ${offStatus} | ${on ? formatUsage(on.usage) : "n/a"} | ${off ? formatUsage(off.usage) : "n/a"} | ${on ? formatHits(on) : "n/a"} |`,
    );
  }
  lines.push("", "## Details", "");
  for (const task of tasks) {
    const on = onRuns.find((result) => result.taskId === task.id);
    const off = offRuns.find((result) => result.taskId === task.id);
    lines.push(`### ${task.id}`, "");
    lines.push(`- category: ${task.category ?? "n/a"}`);
    lines.push(`- prompt: ${task.prompt}`);
    lines.push(
      `- expected entries: ${task.expectedEntries.length > 0 ? task.expectedEntries.join(", ") : "none"}`,
    );
    lines.push(
      `- checks: containsAll=[${task.expect.containsAll.join(", ")}], containsAny=[${task.expect.containsAny.join(", ")}], notContains=[${task.expect.notContains.join(", ")}]`,
    );
    for (const [label, result] of [
      ["memory on", on],
      ["memory off", off],
    ]) {
      if (result === undefined) {
        lines.push(`- ${label}: missing`);
        continue;
      }
      const status = result.errorMessage
        ? `error (${result.errorMessage})`
        : result.pass
          ? "pass"
          : "fail";
      lines.push(
        `- ${label}: ${status}; tokens=${formatUsage(result.usage)}; retrieval hits=${formatHits(result)}; injected chars=${result.injectedChars}`,
      );
      lines.push(`  answer: ${result.text.trim() === "" ? "(empty)" : result.text.trim()}`);
    }
    lines.push("");
  }
  lines.push("## Limits", "");
  lines.push(
    "- Small synthetic task set; results are directional and do not prove production accuracy.",
  );
  lines.push(
    "- Token counts come from the provider response when available; otherwise shown as n/a.",
  );
  lines.push(
    "- Retrieval hits count expected entry names present in the injected system sections.",
  );
  lines.push(
    "- Reports may contain task prompts and model answers; do not commit them if they include private data.",
  );
  lines.push("");
  return `${lines.join("\n")}\n`;
}

function localDateStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function isInside(child, parent) {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function validateReportPath(outPath, dataDir) {
  const forbidden = ["global", "domains", "provisional", "captures", "checkpoints"].map((name) =>
    join(dataDir, name),
  );
  for (const dir of forbidden) {
    if (outPath === dir || isInside(outPath, dir)) {
      fail(`Report path must be outside memory stores: ${outPath}`);
    }
  }
}

async function uniqueReportPath(outPath) {
  if (!(await pathExists(outPath))) return outPath;
  const base = outPath.endsWith(".md") ? outPath.slice(0, -3) : outPath;
  const extension = outPath.endsWith(".md") ? ".md" : "";
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}-${suffix}${extension}`;
    if (!(await pathExists(candidate))) return candidate;
  }
  throw new Error(`Cannot choose a unique report path for ${outPath}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const options = parseArgs(argv);

  if (options.snapshot !== undefined && options.saveSnapshot !== undefined) {
    fail("Use either --snapshot or --save-snapshot, not both");
  }
  if (options.snapshotOnly && options.saveSnapshot === undefined) {
    fail("--snapshot-only requires --save-snapshot <dir>");
  }
  if (!options.snapshotOnly && options.runner === undefined && options.model === undefined) {
    fail(
      "Provide --model <provider/id> or --runner <path>. Running this command explicitly is the only way replay calls a model.",
    );
  }
  if (options.runner !== undefined && !(await pathExists(options.runner))) {
    fail(`Runner not found: ${options.runner}`);
  }
  if (!(await pathExists(options.tasks))) fail(`Task fixture not found: ${options.tasks}`);

  let tasks;
  try {
    const document = await readJson(options.tasks, "task fixture");
    tasks = validateTasksDocument(document, options.tasks);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  const project = await resolveProjectKey(options.projectRoot, options.sourceAgentDir);
  const tempRoot = await mkdtemp(join(tmpdir(), "pi-dual-mem-replay-"));
  let snapshotDir;
  let snapshot;
  try {
    if (options.snapshot !== undefined) {
      snapshotDir = options.snapshot;
      snapshot = await loadSnapshot(snapshotDir);
    } else if (options.saveSnapshot !== undefined) {
      snapshotDir = options.saveSnapshot;
      snapshot = await createSnapshot(options.dataDir, snapshotDir, {
        projectRoot: options.projectRoot,
        projectKey: project.key,
      });
    } else {
      snapshotDir = join(tempRoot, "snapshot");
      snapshot = await createSnapshot(options.dataDir, snapshotDir, {
        projectRoot: options.projectRoot,
        projectKey: project.key,
      });
    }

    if (options.snapshotOnly) {
      console.log(JSON.stringify(snapshot, null, 2));
      return;
    }

    const outPath = options.out ?? join(options.dataDir, "dreams", `replay-${localDateStamp()}.md`);
    validateReportPath(outPath, options.dataDir);

    const results = [];
    for (const task of tasks) {
      for (const mode of ["on", "off"]) {
        const result = await runTask({
          task,
          mode,
          snapshotDir,
          projectKey: project.key,
          projectRoot: options.projectRoot,
          repoRoot: REPO_ROOT,
          tempRoot,
          sourceAgentDir: options.sourceAgentDir,
          model: options.model,
          thinking: options.thinking,
          timeout: options.timeout,
          runner: options.runner,
          snapshotHash: snapshot.hash,
        });
        results.push(result);
      }
    }

    const generatedAt = new Date().toISOString();
    const finalOutPath = await uniqueReportPath(outPath);
    const command = `node scripts/eval-replay.mjs ${argv.join(" ")}`.trim();
    const report = buildReport({
      generatedAt,
      model: options.model,
      thinking: options.thinking,
      tasksPath: options.tasks,
      dataDir: options.dataDir,
      projectRoot: options.projectRoot,
      projectKey: project.key,
      snapshot,
      options: { ...options, out: finalOutPath },
      tasks,
      results,
      command,
    });
    await mkdir(dirname(finalOutPath), { recursive: true });
    await writeFile(finalOutPath, report, "utf8");
    const errors = results.filter((result) => result.errorMessage !== null);
    const onPassed = results.filter((result) => result.mode === "on" && result.pass).length;
    const offPassed = results.filter((result) => result.mode === "off" && result.pass).length;
    console.log(`Replay report: ${finalOutPath}`);
    console.log(
      `Tasks: ${tasks.length}; memory on passed: ${onPassed}/${tasks.length}; memory off passed: ${offPassed}/${tasks.length}; errors: ${errors.length}`,
    );
    if (errors.length > 0) process.exit(1);
  } finally {
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
