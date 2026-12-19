/**
 * End-to-end debug logging through the extension: off by default creates no
 * file, an enabled user config writes real lines, a project config cannot turn
 * it on, and entry bodies never reach the log.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { debugLogger } from "../../src/debug.js";
import piDualMemExtension from "../../src/index.js";
import { ProvenanceStore } from "../../src/provenance.js";
import { seedProjectConfig, seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(
  config: Record<string, unknown>,
  projectConfig?: Record<string, unknown>,
): Promise<{
  root: string;
  dataDir: string;
  ctx: ReturnType<typeof createFakeContext>;
  fake: ReturnType<typeof createFakePi>;
}> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-debug-int-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  if (projectConfig !== undefined) await seedProjectConfig(root, projectConfig);
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  fake.markReady();
  return { root, dataDir, ctx: createFakeContext({ cwd: root }), fake };
}

async function runSession(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
): Promise<void> {
  await fake.emit("session_start", {}, ctx);
  await fake.emit("before_agent_start", createBeforeAgentStartEvent(), ctx);
  await fake.emit("agent_settled", {}, ctx);
  await fake.emit("session_shutdown", {}, ctx);
  await debugLogger.flush();
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function seedGlobalEntry(
  dataDir: string,
  slug: string,
  name: string,
  body: string,
): Promise<void> {
  const dir = join(dataDir, "global", "entries");
  await mkdir(dir, { recursive: true });
  const frontmatter = [
    "---",
    `name: ${name}`,
    "description: SECRET_DESCRIPTION_MARKER",
    "type: preference",
    "created: 2026-12-20T00:00:00.000Z",
    "---",
    "",
  ].join("\n");
  await writeFile(join(dir, `${slug}.md`), `${frontmatter}\n${body}\n`, "utf8");
  await new ProvenanceStore(dataDir).record({ dir, name }, "manual", "upsert");
}

describe("debug logging through the extension", () => {
  it("creates no log file while debug is off by default", async () => {
    const { dataDir, fake, ctx } = await setup({});
    await runSession(fake, ctx);
    expect(await exists(join(dataDir, "debug.log"))).toBe(false);
  });

  it("writes module-prefixed snapshot lines to <dataDir>/debug.log when enabled", async () => {
    const { dataDir, fake, ctx } = await setup({ debug: { enabled: true } });
    await runSession(fake, ctx);
    const path = join(dataDir, "debug.log");
    expect(await exists(path)).toBe(true);
    const text = await readFile(path, "utf8");
    expect(text).toContain("[pi-dual-mem:config] resolved");
    expect(text).toContain("[pi-dual-mem:session] session_start");
    expect(text).toContain("[pi-dual-mem:inject] before_agent_start");
    expect(text).toContain('"libraries"');
    expect(text).toContain('"entries"');
    expect(text).toContain('"indexUsage"');
    expect(text).toContain('"domains"');
    expect(text).toContain('"active"');
  });

  it("ignores a project config that tries to enable debug and writes no log", async () => {
    const { root, dataDir, fake, ctx } = await setup({}, { debug: { enabled: true } });
    await runSession(fake, ctx);
    expect(await exists(join(dataDir, "debug.log"))).toBe(false);

    expect(await exists(join(root, ".pi", "pi-dual-mem.json"))).toBe(true);
    const warnings = ctx.testUi.notifications.map((entry) => entry.message);
    expect(warnings.some((message) => message.includes('"debug"'))).toBe(true);
  });

  it("never writes memory entry bodies or descriptions into the log", async () => {
    const { dataDir, fake, ctx } = await setup({ debug: { enabled: true } });
    await seedGlobalEntry(
      dataDir,
      "secret-entry",
      "Secret",
      "SUPER_SECRET_BODY_MARKER should never reach the debug log",
    );
    await runSession(fake, ctx);
    const text = await readFile(join(dataDir, "debug.log"), "utf8");
    expect(text).not.toContain("SUPER_SECRET_BODY_MARKER");
    expect(text).not.toContain("SECRET_DESCRIPTION_MARKER");
  });
});
