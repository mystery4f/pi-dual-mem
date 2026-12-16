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
import { resolveConfig } from "../../src/config.js";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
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
    expect(text).toContain("~/.pi/agent/dual-mem/global/entries/");
    expect(text).toContain("domains/self/<encoded project key>/entries/");
    expect(text).toContain("domains/shared/<domain name>/entries/");
    expect(text).toContain("domainDefinitions");
    expect(text).toContain("defaultDomains");
    expect(text).toContain(".pi/pi-dual-mem.json");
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
    expect(text).toContain("entries/.index.md");
  });

  it("reports every invalid setting by key and keeps the defaults", () => {
    const config = resolveConfig({ indexCharLimit: "large", injectionCharLimit: -1, dataDir: 42 });
    expect(config.indexCharLimit).toBe(12000);
    expect(config.injectionCharLimit).toBe(30000);
    expect(config.warnings).toHaveLength(3);
    expect(config.warnings[0]).toContain("indexCharLimit");
    expect(config.warnings[1]).toContain("injectionCharLimit");
    expect(config.warnings[2]).toContain("dataDir");
  });

  it("warns at session start about every invalid setting", async () => {
    const root = await tempRoot("pi-dual-mem-warn-");
    const { agentDir } = await seedUserConfig(root, {
      indexCharLimit: 0,
      injectionCharLimit: "large",
    });
    const fake = createFakePi();
    piDualMemExtension(fake.api, { agentDir, cwd: root });
    const ctx = createFakeContext({ cwd: root });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    const warnings = ctx.testUi.notifications.filter((entry) => entry.type === "warning");
    expect(warnings.some((entry) => entry.message.includes("indexCharLimit"))).toBe(true);
    expect(warnings.some((entry) => entry.message.includes("injectionCharLimit"))).toBe(true);
  });

  it("lets a manual file edit appear in the next session", async () => {
    const root = await tempRoot("pi-dual-mem-manual-");
    const dataDir = join(root, "data");
    const { agentDir } = await seedUserConfig(root, { dataDir });
    const fake = createFakePi();
    piDualMemExtension(fake.api, { agentDir, cwd: root });
    const firstCtx = createFakeContext({ cwd: root, sessionId: "first-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, firstCtx);
    await fake.emit("before_agent_start", createBeforeAgentStartEvent(), firstCtx);

    const tool = fake.tools.get("dual_mem_upsert");
    expect(tool).toBeDefined();
    await tool?.execute(
      "call-1",
      { scope: "global", category: "preference", name: "by hand", content: "created by tool" },
      undefined,
      undefined,
      createFakeContext({ cwd: root, sessionId: "first-session" }),
    );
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
    const globalDir = join(dataDir, "global", "entries");
    const selfDir = join(dataDir, "domains", "self", "github.com__owner__repo", "entries");
    const sharedDir = join(dataDir, "domains", "shared", "pi-plugin", "entries");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, "pi-dual-mem.json"), JSON.stringify({ dataDir }), "utf8");
    await writeMemory(
      join(globalDir, "use-pnpm.md"),
      "---\nname: Use pnpm\ntype: preference\ndescription: Package manager choice\n---\n\nUse pnpm.\n",
    );
    await writeMemory(
      join(globalDir, "node-22.md"),
      "---\nname: Node 22\ntype: gotcha\n---\n\nNode 22 is required.\n",
    );
    await writeMemory(
      join(selfDir, "uses-vitest.md"),
      "---\nname: Uses vitest\ntype: architecture\n---\n\nUses vitest.\n",
    );
    await writeMemory(
      join(sharedDir, "cards.md"),
      "---\nname: Tool cards\ntype: convention\n---\n\nCards are self-rendered.\n",
    );
    await writeFile(join(globalDir, "broken.md"), "no frontmatter here\n", "utf8");

    const output = execFileSync(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      encoding: "utf8",
    });

    expect(output).toContain(`Global memory: ${globalDir} (2 entries, 1 invalid files)`);
    expect(output).toContain("  - [preference] Use pnpm — Package manager choice");
    expect(output).toContain("  - [gotcha] Node 22 — Node 22 is required.");
    expect(output).toContain(`Self domain (github.com__owner__repo): ${selfDir} (1 entries)`);
    expect(output).toContain("  - [architecture] Uses vitest — Uses vitest.");
    expect(output).toContain(`Shared domain (pi-plugin): ${sharedDir} (1 entries)`);
    expect(output).toContain("  - [convention] Tool cards — Cards are self-rendered.");
  });

  it("still marks the global store when no project store exists", async () => {
    const root = await tempRoot("pi-dual-mem-skill-empty-");
    const agentDir = join(root, "agent");
    const dataDir = join(root, "data");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, "pi-dual-mem.json"), JSON.stringify({ dataDir }), "utf8");

    const output = execFileSync(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      encoding: "utf8",
    });

    expect(output).toContain(`Global memory: ${join(dataDir, "global", "entries")} (missing)`);
    expect(output).not.toContain("Self domain");
  });
});
