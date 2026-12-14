/**
 * The companion skill and the no-build listing script are user-facing seams:
 * they must name both stores, every setting key and the troubleshooting order,
 * and the script must work in a clean checkout with only Node installed.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import piDualMemExtension from "../../src/index.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const skillPath = join(repoRoot, "skills", "pi-dual-mem", "SKILL.md");
const scriptPath = join(repoRoot, "scripts", "list-memories.mjs");
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function writeMemory(filePath: string, body: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, body, "utf8");
}

describe("companion skill", () => {
  it("names both stores, every setting and the troubleshooting order", async () => {
    const text = await readFile(skillPath, "utf8");
    expect(text).toContain("~/.pi/agent/dual-mem/global/MEMORY.md");
    expect(text).toContain("~/.pi/agent/dual-mem/projects/<project-key>/MEMORY.md");
    expect(text).toContain("indexCharLimit");
    expect(text).toContain("12000");
    expect(text).toContain("injectionCharLimit");
    expect(text).toContain("30000");
    expect(text).toContain("dataDir");
    expect(text).toContain("<agentDir>/dual-mem");
    expect(text).toContain("git remote");
    expect(text).toContain("host[:port]/path");
    expect(text).toContain("local/");
    expect(text).toContain("Troubleshooting order");
    expect(text).toContain("E_MEMORY_UNAVAILABLE");
    expect(text).toContain("MEMORY.md.bak");
  });

  it("reports every invalid setting by key and keeps the defaults", () => {
    const config = loadConfig({
      "pi-dual-mem": { indexCharLimit: "large", injectionCharLimit: -1, dataDir: 42 },
    });
    expect(config.indexCharLimit).toBe(12000);
    expect(config.injectionCharLimit).toBe(30000);
    expect(config.warnings).toHaveLength(3);
    expect(config.warnings[0]).toContain("indexCharLimit");
    expect(config.warnings[1]).toContain("injectionCharLimit");
    expect(config.warnings[2]).toContain("dataDir");
  });

  it("warns at session start about every invalid setting", async () => {
    const fake = createFakePi({
      "pi-dual-mem": { indexCharLimit: 0, injectionCharLimit: "large" },
    });
    piDualMemExtension(fake.api);
    const ctx = createFakeContext();
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    const warnings = ctx.testUi.notifications.filter((entry) => entry.type === "warning");
    expect(warnings.some((entry) => entry.message.includes("indexCharLimit"))).toBe(true);
    expect(warnings.some((entry) => entry.message.includes("injectionCharLimit"))).toBe(true);
  });

  it("lets a manual file edit appear in the next session", async () => {
    const root = await tempRoot("pi-dual-mem-manual-");
    const dataDir = join(root, "data");
    const fake = createFakePi({ "pi-dual-mem": { dataDir } });
    piDualMemExtension(fake.api);
    const firstCtx = createFakeContext({ cwd: root, sessionId: "first-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, firstCtx);
    await fake.emit("before_agent_start", createBeforeAgentStartEvent(), firstCtx);

    await writeMemory(
      join(dataDir, "global", "entries", "by-hand.md"),
      "---\nname: by hand\ntype: preference\ncreated: 2026-12-14T10:00:00.000Z\n---\n\nwritten by hand\n",
    );

    const secondCtx = createFakeContext({ cwd: root, sessionId: "second-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, secondCtx);
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, secondCtx);
    expect(event.systemPromptOptions.sections["dual-mem-global"]).toContain("written by hand");
  });
});

describe("list-memories script", () => {
  it("prints each store path, entry count and every description without a build", async () => {
    const root = await tempRoot("pi-dual-mem-skill-");
    const agentDir = join(root, "agent");
    const dataDir = join(root, "data");
    const globalFile = join(dataDir, "global", "MEMORY.md");
    const projectName = "github.com__owner__repo";
    const projectFile = join(dataDir, "projects", projectName, "MEMORY.md");
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ "pi-dual-mem": { dataDir } }),
      "utf8",
    );
    await writeMemory(
      globalFile,
      "- [preference] Use pnpm.\n- [gotcha] Node 22 is required.\nnot a memory line\n",
    );
    await writeMemory(projectFile, "- [architecture] Uses vitest.\n");

    const output = execFileSync(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      encoding: "utf8",
    });

    expect(output).toContain(`Global memory: ${globalFile} (2 entries, 1 invalid lines)`);
    expect(output).toContain("  - [preference] Use pnpm.");
    expect(output).toContain("  - [gotcha] Node 22 is required.");
    expect(output).toContain(`Project memory (${projectName}): ${projectFile} (1 entries)`);
    expect(output).toContain("  - [architecture] Uses vitest.");
  });

  it("still marks the global store when no project store exists", async () => {
    const root = await tempRoot("pi-dual-mem-skill-empty-");
    const agentDir = join(root, "agent");
    const dataDir = join(root, "data");
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ "pi-dual-mem": { dataDir } }),
      "utf8",
    );

    const output = execFileSync(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      encoding: "utf8",
    });

    expect(output).toContain(`Global memory: ${join(dataDir, "global", "MEMORY.md")} (missing)`);
    expect(output).not.toContain("Project memory");
  });
});
