import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import type { ModelCurationProvider } from "../../src/model-curate.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

function compactEvent(summary: string) {
  return {
    type: "session_compact" as const,
    compactionEntry: {
      id: "compaction-1",
      parentId: null,
      timestamp: Date.now(),
      type: "compaction" as const,
      summary,
      firstKeptEntryId: "entry-1",
      tokensBefore: 1000,
    },
    fromExtension: false,
    reason: "manual" as const,
    willRetry: false,
  };
}

async function setup(
  config: Record<string, unknown> = {},
  branch: unknown[] = [],
  responses: Array<string | Error> = [],
) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-model-curation-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  const calls: string[] = [];
  const provider: ModelCurationProvider = {
    async complete(prompt) {
      calls.push(prompt);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error("unexpected model call");
      return next;
    },
  };
  const fake = createFakePi();
  piDualMemExtension(fake.api, {
    agentDir,
    cwd: root,
    createModelProvider: () => provider,
  });
  const ctx = createFakeContext({ cwd: root, sessionId: "model-curation", branch });
  return { root, dataDir, fake, ctx, calls };
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  args: string,
): Promise<{ message: string; type?: string }> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  await command.handler(args, ctx as unknown as ExtensionCommandContext);
  const notification = ctx.testUi.notifications.at(-1);
  return { message: notification?.message ?? "", type: notification?.type };
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(path)));
    else files.push(path);
  }
  return files;
}

const validCandidate = JSON.stringify({
  candidates: [
    {
      scope: "domain",
      category: "convention",
      name: "Use pnpm",
      description: "Use pnpm in this project",
      content: "Use pnpm in this project",
    },
  ],
});

describe("model curation integration", () => {
  it("makes zero model calls when curate.model is absent or null", async () => {
    for (const config of [{}, { "curate.model": null }]) {
      const { fake, ctx, calls } = await setup(config);
      await fake.emit("session_start", {}, ctx);
      await fake.emit("session_compact", compactEvent("summary"), ctx);
      await fake.emit("session_compact", compactEvent("summary again"), ctx);
      expect(calls).toEqual([]);
      expect(ctx.testUi.notifications).toEqual([]);
      const status = await runCommand(fake, ctx, "status");
      expect(status.message).toContain("pending: 0");
    }
  });

  it("makes exactly one call per compaction and queues a confirmable model candidate", async () => {
    const { dataDir, fake, ctx, calls } = await setup(
      { "curate.model": { provider: "fake", id: "model" } },
      [],
      [validCandidate],
    );
    await fake.emit("session_start", {}, ctx);
    await fake.emit("session_compact", compactEvent("compacted summary"), ctx);
    expect(calls).toHaveLength(1);
    expect(ctx.testUi.notifications.at(-1)?.message).toContain("pending-1");
    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 1 (model 1)");

    const confirmed = await runCommand(fake, ctx, "confirm pending-1");
    expect(confirmed.type).toBe("info");
    expect(confirmed.message).toContain("Saved in domain self");
    const files = await listFiles(dataDir);
    const entry = files.find((file) => file.endsWith(".md")) ?? "";
    expect(await readFile(entry, "utf8")).toContain("Use pnpm in this project");
  });

  it("warns and creates zero candidates for invalid output or provider failure", async () => {
    const invalid = await setup(
      { "curate.model": { provider: "fake", id: "model" } },
      [],
      [
        JSON.stringify({
          candidates: [{ ...JSON.parse(validCandidate).candidates[0], scope: "project" }],
        }),
      ],
    );
    await invalid.fake.emit("session_start", {}, invalid.ctx);
    await invalid.fake.emit("session_compact", compactEvent("summary"), invalid.ctx);
    expect(invalid.calls).toHaveLength(1);
    expect(invalid.ctx.testUi.notifications.at(-1)?.type).toBe("warning");
    expect(invalid.ctx.testUi.notifications.at(-1)?.message).toContain("Model curation skipped");
    expect((await runCommand(invalid.fake, invalid.ctx, "status")).message).toContain("pending: 0");

    const failed = await setup(
      { "curate.model": { provider: "fake", id: "model" } },
      [],
      [new Error("provider down")],
    );
    await failed.fake.emit("session_start", {}, failed.ctx);
    await failed.fake.emit("session_compact", compactEvent("summary"), failed.ctx);
    expect(failed.calls).toHaveLength(1);
    expect(failed.ctx.testUi.notifications.at(-1)?.type).toBe("warning");
    expect(failed.ctx.testUi.notifications.at(-1)?.message).toContain("Model curation failed");
    expect((await runCommand(failed.fake, failed.ctx, "status")).message).toContain("pending: 0");
  });

  it("bounds input to the summary and recent user messages only", async () => {
    const branch = [
      { type: "message", message: { role: "user", content: "old-user-message" } },
      { type: "message", message: { role: "user", content: "second-user-message" } },
      { type: "message", message: { role: "assistant", content: "assistant reply" } },
      { type: "message", message: { role: "user", content: "third-user-message" } },
      { type: "message", message: { role: "user", content: "fourth-user-message" } },
      { type: "message", message: { role: "user", content: "fifth-user-message" } },
      { type: "message", message: { role: "user", content: "sixth-user-message" } },
      { type: "message", message: { role: "toolResult", content: "tool result text" } },
      { type: "message", message: { role: "user", content: "x".repeat(1500) } },
    ];
    const { fake, ctx, calls } = await setup(
      { "curate.model": { provider: "fake", id: "model" } },
      branch,
      [JSON.stringify({ candidates: [] })],
    );
    await fake.emit("session_start", {}, ctx);
    await fake.emit("session_compact", compactEvent("s".repeat(7000)), ctx);
    expect(calls).toHaveLength(1);
    const prompt = calls[0] ?? "";
    expect(prompt).not.toContain("old-user-message");
    expect(prompt).not.toContain("assistant reply");
    expect(prompt).not.toContain("tool result text");
    expect(prompt).not.toContain("s".repeat(6001));
    expect(prompt).toContain("s".repeat(6000));
    expect(prompt).toContain("sixth-user-message");
    expect(prompt).not.toContain("x".repeat(1001));
  });

  it("uses the same replaceable-entry dedupe as rule curation", async () => {
    const { root, dataDir, fake, ctx } = await setup(
      { "curate.model": { provider: "fake", id: "model" } },
      [],
      [
        JSON.stringify({
          candidates: [
            {
              scope: "global",
              category: "convention",
              name: "Use pnpm",
              description: "Use pnpm",
              content: "Use pnpm",
            },
          ],
        }),
      ],
    );
    const entriesDir = join(dataDir, "global", "entries");
    await mkdir(entriesDir, { recursive: true });
    await writeFile(
      join(entriesDir, "use-pnpm.md"),
      "---\nname: Use pnpm\ntype: convention\n---\n\nUse pnpm\n",
      "utf8",
    );
    await fake.emit("session_start", {}, ctx);
    await fake.emit("session_compact", compactEvent("summary"), ctx);
    expect(ctx.testUi.notifications.at(-1)?.message).toContain("Curation skipped");
    expect((await runCommand(fake, ctx, "status")).message).toContain("pending: 0");
    expect(root).toBeTruthy();
  });
});
