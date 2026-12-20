/**
 * `/dual-mem doctor` through the extension command seam: healthy, WARN and
 * FAIL reports, and proof that the command never writes to the data directory.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-doctor-cmd-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const ctx = createFakeContext({ cwd: root, sessionId: "doctor-session" });
  return { root, dataDir, fake, ctx };
}

async function runDoctorCommand(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
): Promise<{ message: string; type?: "info" | "warning" | "error" }> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  await command.handler("doctor", ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1) ?? { message: "" };
}

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

async function snapshotData(dataDir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.set(`${path}/`, "dir");
        await walk(path);
      } else if (entry.isFile()) files.set(path, (await readFile(path)).toString("base64"));
    }
  };
  await walk(dataDir);
  return files;
}

describe("/dual-mem doctor", () => {
  it("reports a healthy workspace and writes nothing", async () => {
    const { dataDir, fake, ctx } = await setup();
    const before = await snapshotData(dataDir);

    const notification = await runDoctorCommand(fake, ctx);

    expect(notification.message).toContain("pi-dual-mem doctor (read-only, nothing was changed)");
    expect(notification.message).toContain("0 WARN, 0 FAIL");
    expect(notification.type).toBe("info");
    expect(await snapshotData(dataDir)).toEqual(before);
  });

  it("reports WARN findings with next steps and a warning notification", async () => {
    const { dataDir, fake, ctx } = await setup();
    await write(join(dataDir, "usage.json"), "{not json");

    const notification = await runDoctorCommand(fake, ctx);

    expect(notification.type).toBe("warning");
    expect(notification.message).toContain("WARN");
    expect(notification.message).toContain("next: /dual-mem status reset");
    expect(notification.message).toContain("0 FAIL");
  });

  it("reports FAIL findings with an error notification and writes nothing", async () => {
    const { dataDir, fake, ctx } = await setup();
    await write(join(dataDir, "global", "entries", "broken.md"), "not frontmatter\n");
    const before = await snapshotData(dataDir);

    const notification = await runDoctorCommand(fake, ctx);

    expect(notification.type).toBe("error");
    expect(notification.message).toMatch(/FAIL\s+entries/);
    expect(notification.message).toContain("next: /dual-mem audit");
    expect(notification.message).toContain("summary: ");
    expect(await snapshotData(dataDir)).toEqual(before);
  });

  it("reports a config warning without calling any model or provider", async () => {
    const { dataDir, fake, ctx } = await setup({ dream: { model: "bad" } });
    const before = await snapshotData(dataDir);

    const notification = await runDoctorCommand(fake, ctx);

    expect(notification.message).toContain("next: /dual-mem config-fill");
    expect(await snapshotData(dataDir)).toEqual(before);
  });

  it("stays read-only when debug logging is enabled", async () => {
    const { root, dataDir, fake, ctx } = await setup({ debug: { enabled: true } });
    const before = await snapshotData(root);

    const notification = await runDoctorCommand(fake, ctx);

    expect(notification.message).toContain("0 WARN, 0 FAIL");
    expect(await snapshotData(root)).toEqual(before);
    expect(await readdir(dataDir).catch(() => null)).toBeNull();
  });
});
