import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { hostScopedName, hostScopedPath } from "../../src/host-file.js";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";
import { resolvePendingViaPanel } from "../support/pending-panel.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-curate-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const ctx = createFakeContext({ cwd: root, sessionId: "curate-session" });
  return { root, dataDir, agentDir, fake, ctx };
}

async function emitPrompt(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  prompt: string,
) {
  const event = createBeforeAgentStartEvent();
  event.prompt = prompt;
  return fake.emit("before_agent_start", event, ctx);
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

describe("heuristic curation integration", () => {
  it("queues a self-domain candidate with evidence, notifies, and writes nothing yet", async () => {
    const { dataDir, fake, ctx } = await setup();
    const results = (await emitPrompt(fake, ctx, "以后都别用 pnpm")) as Array<
      | {
          message?: {
            customType?: string;
            display?: boolean;
            content?: string;
            details?: Record<string, unknown>;
          };
        }
      | undefined
    >;
    const result = results[0];
    expect(result?.message?.customType).toBe("pi-dual-mem:candidate");
    expect(result?.message?.display).toBe(false);
    expect(result?.message?.details?.evidence).toBe("以后都别用 pnpm");
    expect(ctx.testUi.notifications.at(-1)?.message).toContain("pending-1");

    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 1 (shared 0 · local 1)");
    expect((await listFiles(dataDir)).filter((file) => !file.includes("captures"))).toEqual([]);
  });

  it("confirms a candidate through the normal write path with backup log and status refresh", async () => {
    const { dataDir, fake, ctx } = await setup();
    await emitPrompt(fake, ctx, "以后都别用 pnpm");
    const confirmed = await resolvePendingViaPanel(fake, ctx, "confirm");
    expect(confirmed.type).toBe("info");
    expect(confirmed.message).toContain("Saved in domain self (convention)");

    const files = await listFiles(dataDir);
    expect(files.some((file) => file.endsWith(".md"))).toBe(true);
    expect(files.some((file) => file.endsWith(hostScopedName("changes", ".jsonl")))).toBe(true);
    const entry = files.find((file) => file.endsWith(".md")) ?? "";
    expect(await readFile(entry, "utf8")).toContain("以后都别用 pnpm");
    const log = await readFile(hostScopedPath(dataDir, "changes", ".jsonl"), "utf8");
    expect(log).toContain('"operation":"upsert"');
    expect(log).toContain('"scope":"domain"');
    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 0");
  });

  it("does not duplicate a repeated sentence or queue when the queue cap is reached", async () => {
    const { fake, ctx } = await setup({ curate: { maxPending: 1 } });
    await emitPrompt(fake, ctx, "以后都别用 pnpm");
    const second = await emitPrompt(fake, ctx, "以后都别用 pnpm");
    expect((second[0] as { message?: unknown } | undefined)?.message).toBeUndefined();
    const third = await emitPrompt(fake, ctx, "记住要跑测试");
    expect((third[0] as { message?: unknown } | undefined)?.message).toBeUndefined();
    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 1 (shared 0 · local 1)");
  });

  it("uses at most one candidate per turn", async () => {
    const { fake, ctx } = await setup();
    await emitPrompt(fake, ctx, "以后都别用 pnpm。记住要跑测试。");
    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 1 (shared 0 · local 1)");
  });

  it("lists a replaceable entry instead of queuing a duplicate", async () => {
    const { fake, ctx } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "seed-1",
      {
        category: "convention",
        name: "pnpm",
        content: "以后都别用 pnpm",
        description: "以后都别用 pnpm",
      },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).not.toBe(true);
    await emitPrompt(fake, ctx, "以后都别用 pnpm");
    const notice = ctx.testUi.notifications.at(-1)?.message ?? "";
    expect(notice).toContain("pnpm");
    expect(notice).toContain("replace");
    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 0");
  });

  it("skips quoted lines, code blocks, questions, and custom-run events", async () => {
    const { fake, ctx } = await setup();
    const prompt =
      "看看\n```\nremember always use pnpm\n```\n> remember always use pnpm\n记住以后都别用 pnpm？";
    const results = await emitPrompt(fake, ctx, prompt);
    expect((results[0] as { message?: unknown } | undefined)?.message).toBeUndefined();
    expect(ctx.testUi.notifications).toEqual([]);

    const custom = createBeforeAgentStartEvent() as unknown as {
      messageType: string;
      prompt: string;
      message: { customType: string; content: string; display: boolean };
    };
    custom.messageType = "custom";
    custom.message = { customType: "other", content: "remember to use pnpm", display: false };
    const customResults = await fake.emit("before_agent_start", custom, ctx);
    expect((customResults[0] as { message?: unknown } | undefined)?.message).toBeUndefined();
    expect(ctx.testUi.notifications).toEqual([]);
  });

  it("routes a named active shared domain and writes there after confirm", async () => {
    const { dataDir, fake, ctx } = await setup({
      domains: {
        definitions: { frontend: "frontend conventions" },
        defaults: ["frontend"],
      },
    });
    await emitPrompt(fake, ctx, "记住，以后都别用 pnpm，记进 frontend");
    const result = await resolvePendingViaPanel(fake, ctx, "confirm");
    expect(result.type).toBe("info");
    const files = await listFiles(dataDir);
    expect(
      files.some((file) => file.includes(join("domains", "shared", "frontend", "entries"))),
    ).toBe(true);
  });

  it("drops candidates for inactive or unknown shared domain names", async () => {
    const { fake, ctx } = await setup({
      domains: {
        definitions: { frontend: "frontend conventions", backend: "backend conventions" },
        defaults: ["frontend"],
      },
    });
    for (const prompt of [
      "记住，以后都别用 pnpm，记进 backend",
      "记住，以后都别用 pnpm，记进 unknown-domain",
    ]) {
      const results = await emitPrompt(fake, ctx, prompt);
      expect((results[0] as { message?: unknown } | undefined)?.message).toBeUndefined();
    }
    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 0");
  });

  it("warns about capacity overage before confirm and refuses a corrupting write", async () => {
    const { dataDir, fake, ctx } = await setup({ limits: { index: 10 } });
    const results = (await emitPrompt(fake, ctx, "以后都别用 pnpm")) as Array<
      { message?: { details?: { warnings?: string[] } } } | undefined
    >;
    expect(results[0]?.message?.details?.warnings?.join(" ")).toContain("index");
    const notice = ctx.testUi.notifications.at(-1)?.message ?? "";
    expect(notice).toContain("exceed");
    const confirmed = await resolvePendingViaPanel(fake, ctx, "confirm");
    expect(confirmed.type).toBe("error");
    expect(confirmed.message).toContain("index would reach");
    expect((await listFiles(dataDir)).filter((file) => !file.includes("captures"))).toEqual([]);
  });

  it("warns about body overage before confirm and refuses the invalid write", async () => {
    const { dataDir, fake, ctx } = await setup({ limits: { entryBody: 5 } });
    const results = (await emitPrompt(fake, ctx, "以后都别用 pnpm")) as Array<
      { message?: { details?: { warnings?: string[] } } } | undefined
    >;
    expect(results[0]?.message?.details?.warnings?.join(" ")).toContain("body");
    const confirmed = await resolvePendingViaPanel(fake, ctx, "confirm");
    expect(confirmed.type).toBe("error");
    expect(confirmed.message).toContain("body");
    expect((await listFiles(dataDir)).filter((file) => !file.includes("captures"))).toEqual([]);
  });

  it("disables the collector when curate.heuristics is false", async () => {
    const { fake, ctx } = await setup({ curate: { heuristics: false } });
    const results = await emitPrompt(fake, ctx, "以后都别用 pnpm");
    expect((results[0] as { message?: unknown } | undefined)?.message).toBeUndefined();
    expect(ctx.testUi.notifications).toEqual([]);
  });

  it("keeps the before_agent_start result free of candidate messages when nothing matches", async () => {
    const { fake, ctx } = await setup();
    const event = createBeforeAgentStartEvent();
    const results = await fake.emit("before_agent_start", event, ctx);
    expect(results[0]).toBeUndefined();
    expect(JSON.stringify(event.systemPromptOptions.sections)).not.toContain(
      "Curated memory candidate",
    );
    expect(ctx.testUi.notifications).toEqual([]);
  });
});
