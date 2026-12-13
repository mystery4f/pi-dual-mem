#!/usr/bin/env node
/**
 * Wire probe, no real model call: pi's real SDK session loads the installed packages named
 * on the command line (the same source strings and order as settings.json) and talks to a
 * local stub that answers every chat completion with "pong". Each captured request body is
 * saved under .tmp/wire/ and summarised: system message count and size, the top-level tags,
 * which watched tags are absent and how many tools share the watched prefix. Use it to prove
 * that a section reaches the provider: unit tests run on a fake pi and cannot show what an
 * earlier extension's forced prompt did to the sections.
 *
 * Usage: node scripts/probe-wire.mjs <variant> <package-name>...
 *   <variant>      label for the captured files: .tmp/wire/<variant>-<turn>-<request>.json
 *   <package-name> "name" from each package's package.json; name this package too, so it is
 *                  loaded from its checkout
 * Env:
 *   ORDER=args      load the named packages in command-line order, which simulates moving
 *                   them inside settings.json without editing it
 *   PROBE_TAGS      comma-separated top-level tags to report; default: the three this plugin
 *                   writes. An empty store renders no section, so an absent tag is reported,
 *                   not treated as a failure
 *   PROBE_TOOLS     tool-name prefix to count; default: dual_mem
 *   PROBE_CWD       working directory for the session; default: a fresh temp directory
 *   PROBE_FULL=1    also load skills and context files
 *   KEEP_BUILTIN=1  keep pi's builtin extensions
 *   PI_AGENT_DIR    replaces ~/.pi/agent
 * Exit codes: 0 requests captured with no load or extension error, 1 otherwise, 2 a usage
 * error, an unreadable settings.json or a named package missing from it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

const [variant = "v", ...wanted] = process.argv.slice(2);
if (wanted.length === 0) {
  console.error("usage: node scripts/probe-wire.mjs <variant> <package-name>...");
  process.exit(2);
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const agentDir = process.env.PI_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const watchedTags = (process.env.PROBE_TAGS ?? "dual-mem-global,dual-mem-project,dual-mem-guidance")
  .split(",")
  .filter(Boolean);
const toolPrefix = process.env.PROBE_TOOLS ?? "dual_mem";
const full = process.env.PROBE_FULL === "1";
const wireDir = join(repoRoot, ".tmp", "wire");
await mkdir(wireDir, { recursive: true });

const sourceRoot = (source) => {
  if (source.startsWith("npm:")) return join(agentDir, "npm", "node_modules", source.slice(4));
  if (source.startsWith("git:")) return join(agentDir, "git", source.slice(4));
  return isAbsolute(source) ? source : join(agentDir, source);
};

let settings;
try {
  settings = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"));
} catch (error) {
  console.error(`probe-wire: cannot read settings.json under ${agentDir}: ${error.message}`);
  process.exit(2);
}

const picked = [];
for (const [index, entry] of (settings.packages ?? []).entries()) {
  const source = typeof entry === "string" ? entry : entry.source;
  const filter = typeof entry === "string" ? undefined : entry.extensions;
  if (!source || (Array.isArray(filter) && filter.length === 0)) continue;
  let name;
  try {
    name = JSON.parse(readFileSync(join(sourceRoot(source), "package.json"), "utf8")).name;
  } catch {
    continue;
  }
  if (wanted.includes(name)) picked.push({ index, source, name, root: sourceRoot(source) });
}
// ORDER=args loads the picked packages in command-line order instead of settings order.
if (process.env.ORDER === "args")
  picked.sort((a, b) => wanted.indexOf(a.name) - wanted.indexOf(b.name));
const missing = wanted.filter((name) => !picked.some((p) => p.name === name));
if (missing.length > 0) {
  console.error("not in settings.json:", missing.join(","));
  process.exit(2);
}
for (const p of picked) console.log(`[${p.index}] ${p.name} <- ${p.source}`);

const seen = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    let json = {};
    try {
      json = JSON.parse(body);
    } catch {
      json = {};
    }
    seen.push(json);
    const usage = { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 };
    const chunk = (delta, finish) =>
      `data: ${JSON.stringify({
        id: "chatcmpl-stub",
        object: "chat.completion.chunk",
        created: 1,
        model: "stub",
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(finish ? { usage } : {}),
      })}\n\n`;
    if (json.stream === false) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-stub",
          object: "chat.completion",
          created: 1,
          model: "stub",
          choices: [
            { index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" },
          ],
          usage,
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(chunk({ role: "assistant", content: "pong" }, null));
    res.write(chunk({}, "stop"));
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

const root = await mkdtemp(join(tmpdir(), `pi-wire-${variant}-`));
const cwd = process.env.PROBE_CWD ?? join(root, "cwd");
await mkdir(cwd, { recursive: true });
await writeFile(
  join(root, "models.json"),
  JSON.stringify({
    $schema: "https://pi.dev/schemas/models.schema.json",
    providers: {
      probe: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        api: "openai-completions",
        apiKey: "probe-key",
        models: [
          {
            id: "stub",
            name: "stub",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 200000,
            maxTokens: 8192,
          },
        ],
      },
    },
  }),
);

const settingsManager = SettingsManager.inMemory({ packages: picked.map((p) => p.source) });
const keep = picked.map((p) => p.root);
const loader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager,
  noSkills: !full,
  noContextFiles: !full,
  noThemes: true,
  noPromptTemplates: true,
  disabledBuiltinExtensions: ["mcp"],
  extensionsOverride: (base) => ({
    ...base,
    extensions: base.extensions.filter(
      (ext) =>
        process.env.KEEP_BUILTIN === "1" ||
        keep.some((k) => ext.path === k || ext.path.startsWith(`${k}/`)),
    ),
  }),
});
await loader.reload();
const loadErrors = loader.getExtensions().errors;
console.log("loader errors:", JSON.stringify(loadErrors).slice(0, 400));
console.log(
  "loaded:",
  loader
    .getExtensions()
    .extensions.map((ext) => ext.path.replace(agentDir, "~agent"))
    .join(" | "),
);

const modelRuntime = await ModelRuntime.create({
  authPath: join(root, "auth.json"),
  modelsPath: join(root, "models.json"),
  refreshOnCreate: false,
});
const model = modelRuntime.getModel("probe", "stub");
if (!model) {
  console.error("probe-wire: the stub model is missing");
  process.exit(1);
}
const { session, extensionsResult } = await createAgentSession({
  cwd,
  agentDir,
  modelRuntime,
  model,
  resourceLoader: loader,
  sessionManager: SessionManager.inMemory(cwd),
  settingsManager,
});
console.log("session extension errors:", JSON.stringify(extensionsResult.errors).slice(0, 400));
console.log(
  `${toolPrefix} tools:`,
  session
    .getActiveToolNames()
    .filter((name) => name.startsWith(toolPrefix))
    .join(",") || "none",
);

const errors = [];
session.subscribe((event) => {
  if (event.type === "extension_error") {
    errors.push(
      `${event.path?.split("/").slice(-2)[0]}:${event.event}:${String(event.error).slice(0, 160)}`,
    );
  }
});

for (let turn = 1; turn <= 2; turn++) {
  const before = seen.length;
  await session.prompt(`ping ${turn}`);
  for (let i = before; i < seen.length; i++) {
    const json = seen[i];
    await writeFile(join(wireDir, `${variant}-${turn}-${i}.json`), JSON.stringify(json, null, 1));
    const systems = (json.messages ?? []).filter((m) => m.role === "system");
    const text = systems
      .map((m) =>
        typeof m.content === "string"
          ? m.content
          : (m.content ?? []).map((part) => part.text ?? "").join(""),
      )
      .join("\n\u0000\n");
    const tags = [];
    for (const match of text.matchAll(/^<([a-z_0-9-]+)>/gm))
      if (!tags.includes(match[1])) tags.push(match[1]);
    const tools = (json.tools ?? [])
      .map((tool) => tool.function?.name)
      .filter((name) => typeof name === "string" && name.startsWith(toolPrefix));
    const absent = watchedTags.filter((tag) => !text.includes(`<${tag}>`));
    console.log(
      `turn ${turn} req ${i}: systems=${systems.length} chars=${text.length} ${toolPrefix}_tools=${tools.length} absent=[${absent.join(",")}]`,
    );
    console.log(`   tags: ${tags.join(",")}`);
  }
}

const failed =
  loadErrors.length > 0 ||
  extensionsResult.errors.length > 0 ||
  errors.length > 0 ||
  seen.length === 0;
console.log("extension errors:", errors.length > 0 ? errors.slice(0, 8).join(" || ") : "none");
session.dispose();
server.close();
await rm(root, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
