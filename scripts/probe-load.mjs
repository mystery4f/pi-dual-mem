#!/usr/bin/env node
/**
 * Load check: pi's real resource loader loads this package alone, with no model call, and
 * the script fails when the extension did not load. The test suite runs against a fake pi,
 * so a factory that calls an action method stays green there while the real loader (which
 * hands the factory throwing stubs) drops the whole extension; only this check sees that.
 * Run it before a release.
 *
 * Usage: node scripts/probe-load.mjs [cwd] [package-source]
 *   cwd            directory the loader resolves from; default: this repository
 *   package-source pi package source; default: this repository's absolute path
 * Env: PI_AGENT_DIR replaces ~/.pi/agent.
 * Exit codes: 0 loaded without errors, 1 load errors, 2 the pi package cannot be imported.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
let sdk;
try {
  sdk = await import("@earendil-works/pi-coding-agent");
} catch (error) {
  console.error(`probe-load: cannot import the pi package: ${error.message}`);
  process.exit(2);
}

const agentDir = process.env.PI_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const cwd = process.argv[2] ?? repoRoot;
const source = process.argv[3] ?? repoRoot;
const settingsManager = sdk.SettingsManager.inMemory({ packages: [source] });
const loader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager });
await loader.reload();

const result = loader.getExtensions();
const errors = Array.isArray(result.errors) ? result.errors : [];
console.log("cwd:", cwd);
console.log("source:", JSON.stringify(source));
console.log("errors:", JSON.stringify(errors, null, 1));
console.log("warnings:", JSON.stringify(result.warnings ?? [], null, 1));
console.log("extensions:", result.extensions.length);
for (const extension of result.extensions) {
  console.log("  ", extension.path ?? extension.name ?? Object.keys(extension).join(","));
}
const { skills, diagnostics } = loader.getSkills();
console.log("skills:", skills.map((skill) => skill.name).join(",") || "(none)");
console.log(
  "skill diagnostics:",
  JSON.stringify(diagnostics.filter((diagnostic) => /dual/i.test(JSON.stringify(diagnostic)))),
);
process.exit(errors.length === 0 ? 0 : 1);
