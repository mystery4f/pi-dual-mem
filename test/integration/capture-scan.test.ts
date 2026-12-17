/**
 * End-to-end T0 capture and Sleep-style scan integration: prompt/tool capture,
 * assistant switches, archive consumption and provisional candidate reuse.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension, { type ExtensionOptions } from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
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
  config: Record<string, unknown> = {},
  extensionOptions: Omit<ExtensionOptions, "agentDir" | "cwd"> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-capture-scan-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    projectKey: "capture-scan-project",
    "curate.heuristics": false,
    ...config,
  });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root, ...extensionOptions });
  const ctx = createFakeContext({ cwd: root, sessionId: "capture-session" });
  return { root, dataDir, fake, ctx };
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

async function waitForDream(ctx: ReturnType<typeof createFakeContext>) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const notification = ctx.testUi.notifications.find(
      (item) =>
        item.message.includes("Dream report:") ||
        item.message.includes("Dream skipped:") ||
        item.message.includes("Dream failed:"),
    );
    if (notification !== undefined) return notification;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("dream did not finish");
}

async function emitUser(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  prompt: string,
) {
  await fake.emit("before_agent_start", { ...createBeforeAgentStartEvent(), prompt }, ctx);
}

async function records(dataDir: string): Promise<Array<Record<string, unknown>>> {
  const files = (await listFiles(join(dataDir, "captures"))).filter((file) =>
    file.endsWith(".json"),
  );
  const parsed: Array<Record<string, unknown>> = [];
  for (const file of files)
    parsed.push(JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>);
  return parsed;
}

describe("capture and scan integration", () => {
  it("captures user prompts and tool activities, skipping slash commands and nested tools", async () => {
    const { dataDir, fake, ctx } = await setup();
    await emitUser(fake, ctx, "Please use pnpm for installs");
    await emitUser(fake, ctx, "/dual-mem status");
    await emitUser(fake, ctx, "Please use pnpm for installs");

    await fake.emit(
      "tool_execution_start",
      { toolName: "read", toolCallId: "call-1", args: { file_path: "/repo/src/a.ts" } },
      ctx,
    );
    await fake.emit(
      "tool_execution_end",
      { toolName: "read", toolCallId: "call-1", isError: false },
      ctx,
    );
    await fake.emit(
      "tool_execution_start",
      {
        toolName: "subagent",
        toolCallId: "call-2",
        parentToolCallId: "call-1",
        args: { file_path: "/repo/src/b.ts" },
      },
      ctx,
    );
    await fake.emit(
      "tool_execution_end",
      { toolName: "subagent", toolCallId: "call-2", parentToolCallId: "call-1", isError: true },
      ctx,
    );

    const captured = await records(dataDir);
    expect(captured.filter((item) => item.kind === "user").map((item) => item.text)).toEqual([
      "Please use pnpm for installs",
    ]);
    expect(captured.filter((item) => item.kind === "tool").map((item) => item.tool)).toEqual([
      { name: "read", outcome: "ok", target: "/repo/src/a.ts" },
    ]);
  });

  it("keeps assistant text and thinking off by default and captures them when enabled", async () => {
    const off = await setup();
    await off.fake.emit(
      "message_end",
      {
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "assistant answer" },
            { type: "thinking", thinking: "private reasoning" },
          ],
        },
      },
      off.ctx,
    );
    expect(await records(off.dataDir)).toEqual([]);

    const on = await setup({ "capture.assistant": true, "capture.thinking": true });
    await on.fake.emit(
      "message_end",
      {
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "private reasoning" },
            { type: "text", text: "assistant answer" },
            { type: "toolCall", id: "x", name: "read", arguments: {} },
          ],
        },
      },
      on.ctx,
    );
    const captured = await records(on.dataDir);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.kind).toBe("assistant");
    expect(captured[0]?.text).toBe("assistant answer");
    expect(captured[0]?.thinking).toBe("private reasoning");
  });

  it("consumes scanned T0 records, keeps full history in the next prompt and reuses pending candidates", async () => {
    const prompts: string[] = [];
    const { dataDir, fake, ctx } = await setup(
      { "dream.model": { provider: "test", id: "dream-1" } },
      {
        createDreamProvider: () => ({
          async complete(prompt) {
            prompts.push(prompt);
            return JSON.stringify({
              report: "A repeated pnpm preference should live in global memory.",
              candidates: [
                {
                  action: "upsert",
                  scope: "global",
                  category: "convention",
                  name: "pnpm-preference",
                  description: "use pnpm for installs",
                  content: "Use pnpm for package installs in every repository.",
                },
              ],
            });
          },
        }),
      },
    );
    await emitUser(fake, ctx, "We prefer pnpm everywhere");
    await emitUser(fake, ctx, "Remember pnpm for installs");

    const started = await runCommand(fake, ctx, "dream-run");
    expect(started.type).toBe("info");
    expect(started.message).toContain("Dream started");
    const report = await waitForDream(ctx);
    expect(report.message).toContain("Dream report:");
    expect(prompts[0]).toContain("## Complete T0 history: 2 records across 1 sessions");
    expect(prompts[0]).toContain("We prefer pnpm everywhere");
    expect(prompts[0]).toContain("Remember pnpm for installs");

    const activeAfter = (await listFiles(join(dataDir, "captures"))).filter(
      (file) => !file.includes("archive") && file.endsWith(".json"),
    );
    expect(activeAfter).toEqual([]);
    const archived = (await listFiles(join(dataDir, "captures"))).filter(
      (file) => file.endsWith(".json") && file.includes("archive"),
    );
    expect(archived).toHaveLength(2);

    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 1 (dream 1)");
    expect(status.message).toContain("provisional pending 1");
    const pendingId = /dream-[0-9a-f]{8}/.exec(status.message)?.[0];
    expect(pendingId).toBeDefined();

    const secondStarted = await runCommand(fake, ctx, "dream-run");
    expect(secondStarted.message).toContain("Dream started");
    ctx.testUi.notifications.length = 0;
    const secondReport = await waitForDream(ctx);
    expect(secondReport.message).toContain("Dream report:");
    expect(prompts[1]).toContain("## Complete T0 history: 2 records across 1 sessions");
    expect(prompts[1]).toContain("#### record");
    expect(prompts[1]).toContain(`## Provisional candidates (persistent pool)`);
    expect(prompts[1]).toContain(`${pendingId} [pending] action=upsert target=global`);
    expect((await runCommand(fake, ctx, "status")).message).toContain("pending: 1 (dream 1)");

    const confirmed = await runCommand(fake, ctx, `confirm ${pendingId}`);
    expect(confirmed.type).toBe("info");
    expect(confirmed.message).toContain("Saved in global (convention)");
    expect(await runCommand(fake, ctx, "status")).toMatchObject({
      message: expect.stringContaining("pending: 0"),
    });
    const provisionalArchive = (await listFiles(join(dataDir, "provisional"))).filter((file) =>
      file.includes("archive"),
    );
    expect(provisionalArchive).toHaveLength(1);
    const provenance = await readFile(join(dataDir, "provenance.json"), "utf8");
    expect(provenance).toContain('"source": "curate-model"');
  });
});
