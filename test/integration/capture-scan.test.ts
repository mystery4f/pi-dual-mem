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
import { hostScopedPath } from "../../src/host-file.js";
import piDualMemExtension, { type ExtensionOptions } from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { seedDreamCheckpoint } from "../support/dream-checkpoint.js";
import { fakeDreamRuntimeOpener } from "../support/dream-runtime.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
  createMouseEvent,
} from "../support/fake-pi.js";
import { resolvePendingViaPanel } from "../support/pending-panel.js";

const roots: string[] = [];

const ESC = String.fromCharCode(27);
function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

afterEach(async () => {
  await Promise.all(
    roots.map((root) =>
      rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    ),
  );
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
    curate: { heuristics: false },
    ...config,
  });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root, ...extensionOptions });
  const ctx = createFakeContext({ cwd: root, sessionId: "capture-session" });
  return { root, dataDir, agentDir, fake, ctx };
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
        item.message.includes("Dream run —") ||
        item.message.includes("Dream skipped —") ||
        item.message.includes("Dream cancelled:") ||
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
  it("captures user prompts and ignores tool activities, skipping slash commands and nested tools", async () => {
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
    expect(captured.filter((item) => item.kind === "tool")).toEqual([]);
  });
  it("captures tool calls only when the master switch and a sub-switch allow it", async () => {
    const emission = async (
      fake: ReturnType<typeof createFakePi>,
      ctx: ReturnType<typeof createFakeContext>,
      call: {
        id: string;
        name: string;
        args?: unknown;
        isError?: boolean;
        result?: unknown;
        parent?: string;
      },
    ) => {
      await fake.emit(
        "tool_execution_start",
        {
          type: "tool_execution_start",
          toolCallId: call.id,
          toolName: call.name,
          args: call.args ?? {},
          ...(call.parent === undefined ? {} : { parentToolCallId: call.parent }),
        },
        ctx,
      );
      await fake.emit(
        "tool_execution_end",
        {
          type: "tool_execution_end",
          toolCallId: call.id,
          toolName: call.name,
          isError: call.isError ?? false,
          result: call.result ?? { content: [], details: undefined },
          ...(call.parent === undefined ? {} : { parentToolCallId: call.parent }),
        },
        ctx,
      );
    };
    type ToolRecord = {
      tool?: { name?: string; outcome?: string; path?: string; error?: string; target?: string };
    };
    const toolRecords = async (dataDir: string) =>
      (await records(dataDir)).filter((item) => item.kind === "tool") as Array<ToolRecord>;

    const off = await setup();
    await emission(off.fake, off.ctx, {
      id: "c1",
      name: "read",
      args: { file_path: "/repo/a.ts" },
    });
    expect(await toolRecords(off.dataDir)).toEqual([]);

    const masterOnly = await setup({
      capture: { toolCalls: { enabled: true, paths: false, failures: false } },
    });
    await emission(masterOnly.fake, masterOnly.ctx, {
      id: "c1",
      name: "read",
      args: { file_path: "/repo/a.ts" },
    });
    await emission(masterOnly.fake, masterOnly.ctx, {
      id: "c2",
      name: "bash",
      isError: true,
      result: { content: [{ type: "text", text: "command failed" }] },
    });
    expect(await toolRecords(masterOnly.dataDir)).toEqual([]);

    const subWithoutMaster = await setup({
      capture: { toolCalls: { enabled: false, paths: true, failures: true } },
    });
    await emission(subWithoutMaster.fake, subWithoutMaster.ctx, {
      id: "c1",
      name: "read",
      args: { file_path: "/repo/a.ts" },
    });
    expect(await toolRecords(subWithoutMaster.dataDir)).toEqual([]);

    const paths = await setup({
      capture: { toolCalls: { enabled: true, paths: true, failures: false } },
    });
    // Successful path-bearing call, then a pathless success that must be skipped.
    await emission(paths.fake, paths.ctx, {
      id: "c1",
      name: "read",
      args: { file_path: "/repo/a.ts" },
    });
    await emission(paths.fake, paths.ctx, { id: "c2", name: "bash", args: { command: "ls" } });
    // A nested call carrying a parent id follows the same rules.
    await emission(paths.fake, paths.ctx, {
      id: "c3",
      name: "grep",
      args: { path: "/repo/b.ts" },
      parent: "c1",
    });
    // dual_mem_* calls are skipped.
    await emission(paths.fake, paths.ctx, {
      id: "c4",
      name: "dual_mem_read",
      args: { path: "/repo/c.ts" },
    });
    // A failed call is skipped while failures is off.
    await emission(paths.fake, paths.ctx, {
      id: "c5",
      name: "read",
      args: { file_path: "/repo/d.ts" },
      isError: true,
      result: { content: [{ type: "text", text: "ENOENT" }] },
    });
    const pathRecords = await toolRecords(paths.dataDir);
    expect(pathRecords.map((item) => item.tool)).toEqual([
      { name: "read", outcome: "ok", path: "/repo/a.ts" },
      { name: "grep", outcome: "ok", path: "/repo/b.ts" },
    ]);

    const failures = await setup({
      capture: { toolCalls: { enabled: true, paths: false, failures: true } },
    });
    await emission(failures.fake, failures.ctx, {
      id: "c1",
      name: "read",
      args: { file_path: "/repo/a.ts" },
      isError: true,
      result: { content: [{ type: "text", text: "ENOENT: no such file token=supersecret" }] },
    });
    await emission(failures.fake, failures.ctx, {
      id: "c2",
      name: "bash",
      isError: true,
      result: { content: [{ type: "text", text: "exit code 1" }] },
    });
    const failureRecords = await toolRecords(failures.dataDir);
    expect(failureRecords).toHaveLength(2);
    const readFailure = failureRecords.find((item) => item.tool?.name === "read");
    const bashFailure = failureRecords.find((item) => item.tool?.name === "bash");
    // paths is off, so even the failed call that had a path records none.
    expect(readFailure?.tool?.path).toBeUndefined();
    expect(readFailure?.tool?.error).toContain("ENOENT");
    expect(readFailure?.tool?.error).not.toContain("supersecret");
    expect(bashFailure?.tool).toMatchObject({ name: "bash", outcome: "failed" });
    expect(bashFailure?.tool?.path).toBeUndefined();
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

    const on = await setup({ capture: { assistant: true, thinking: true } });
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

  it("keeps scanned T0 records active while the next round scans only unread captures", async () => {
    const prompts: string[] = [];
    const { dataDir, fake, ctx } = await setup(
      { dream: { model: { provider: "test", id: "dream-1" } } },
      {
        openDreamRuntime: fakeDreamRuntimeOpener(async (prompt) => {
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
        }),
      },
    );
    await emitUser(fake, ctx, "We prefer pnpm everywhere");
    await emitUser(fake, ctx, "Remember pnpm for installs");

    const started = await runCommand(fake, ctx, "dream-nightly");
    expect(started.type).toBe("info");
    expect(started.message).toContain("Dream started");
    const report = await waitForDream(ctx);
    expect(report.message).toContain("Dream report:");
    expect(prompts[0]).toContain("<run-header>");
    expect(prompts[0]).toContain("Scan window boundary: latest 2 active T0 records");
    expect(prompts[0]).toContain("outsideWindow=0");
    expect(prompts[0]).not.toContain("<memory-data>");
    expect(prompts[0]).not.toContain("We prefer pnpm everywhere");
    expect(prompts[0]).not.toContain("Remember pnpm for installs");

    const activeAfter = (await listFiles(join(dataDir, "captures"))).filter(
      (file) => !file.includes("archive") && file.endsWith(".json"),
    );
    expect(activeAfter).toHaveLength(2);
    const archived = (await listFiles(join(dataDir, "captures"))).filter(
      (file) => file.endsWith(".json") && file.includes("archive"),
    );
    expect(archived).toEqual([]);

    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 1 (shared 1 · local 0)");
    expect(status.message).not.toContain("provisional pending");
    const pendingId = /dream-[0-9a-f]{8}/.exec(status.message)?.[0];
    expect(pendingId).toBeDefined();

    await emitUser(fake, ctx, "A fresh neutral note for the second round");
    const secondStarted = await runCommand(fake, ctx, "dream-nightly");
    expect(secondStarted.message).toContain("Dream started");
    ctx.testUi.notifications.length = 0;
    const secondReport = await waitForDream(ctx);
    expect(secondReport.message).toContain("Dream run —");
    expect(prompts[1]).toContain("<run-header>");
    expect(prompts[1]).toContain("Scan window boundary: latest 1 active T0 records");
    expect(prompts[1]).toContain("outsideWindow=0");
    expect(prompts[1]).not.toContain("<memory-data>");
    expect(prompts[1]).not.toContain("We prefer pnpm everywhere");
    expect(prompts[1]).not.toContain("## Provisional candidates");
    expect(prompts[1]).not.toContain(pendingId);
    expect((await runCommand(fake, ctx, "status")).message).toContain(
      "pending: 1 (shared 1 · local 0)",
    );

    const confirmed = await resolvePendingViaPanel(fake, ctx, "confirm");
    expect(confirmed.type).toBe("info");
    expect(confirmed.message).toContain("Saved in global (convention)");
    expect(await runCommand(fake, ctx, "status")).toMatchObject({
      message: expect.stringContaining("pending: 0"),
    });
    const reviewFiles = await listFiles(join(dataDir, "reviews"));
    const historyPath = reviewFiles.find((file) =>
      file.includes(join("history", `${pendingId}.json`)),
    );
    expect(historyPath).toBeDefined();
    const confirmedItem = JSON.parse(await readFile(historyPath ?? "", "utf8")) as {
      status: string;
      decision: { outcome: string; by: string };
    };
    expect(confirmedItem.status).toBe("applied");
    expect(confirmedItem.decision).toMatchObject({ outcome: "confirmed", by: "user" });
    const provenance = await readFile(hostScopedPath(dataDir, "provenance", ".json"), "utf8");
    expect(provenance).toContain('"source": "curate-model"');
  });
  it("shows compact capture stats on the folded status widget", async () => {
    const { root, fake, ctx } = await setup();
    await emitUser(fake, ctx, "Please use pnpm for installs");
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "capture-widget-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");
    const folded = stripAnsi(component.render(120).join("\n"));
    expect(folded).toContain("capture 1 unread");
    expect(folded).not.toContain("0 outside");
    expect(folded).not.toContain("0 provisional");
    expect(folded).not.toContain("0 refused");
    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const expanded = stripAnsi(component.render(120).join("\n"));
    expect(expanded).not.toContain("capture");
  });
  it("shows captures after the light checkpoint cursor as unread", async () => {
    const { root, dataDir, agentDir, fake, ctx } = await setup({
      project: { key: "capture-scan-project" },
    });
    await emitUser(fake, ctx, "First capture");
    await emitUser(fake, ctx, "Second capture");
    const captured = await records(dataDir);
    expect(captured).toHaveLength(2);
    const sorted = [...captured].sort((left, right) => {
      const byTime = String(left.createdAt).localeCompare(String(right.createdAt));
      return byTime !== 0 ? byTime : String(left.id).localeCompare(String(right.id));
    });
    const oldest = sorted[0];
    expect(oldest).toBeDefined();
    if (oldest === undefined) return;
    await seedDreamCheckpoint(dataDir, "capture-scan-project", "light", {
      captureCursor: { id: String(oldest.id), createdAt: String(oldest.createdAt) },
    });
    const statusFake = createFakePi();
    piDualMemExtension(statusFake.api, { agentDir, cwd: root });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "capture-unread-session" });
    await statusFake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionCtx,
    );
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");
    const folded = stripAnsi(component.render(120).join("\n"));
    expect(folded).toContain("capture 1 unread");
  });

  it("hides older active captures when the light checkpoint cursor is at the newest record", async () => {
    const { root, dataDir, agentDir, fake, ctx } = await setup({
      project: { key: "capture-scan-project" },
    });
    await emitUser(fake, ctx, "Early capture");
    await emitUser(fake, ctx, "Middle capture");
    await emitUser(fake, ctx, "Newest capture");
    const captured = await records(dataDir);
    expect(captured).toHaveLength(3);
    const sorted = [...captured].sort((left, right) => {
      const byTime = String(left.createdAt).localeCompare(String(right.createdAt));
      return byTime !== 0 ? byTime : String(left.id).localeCompare(String(right.id));
    });
    const newest = sorted.at(-1);
    expect(newest).toBeDefined();
    if (newest === undefined) return;
    // lastAttemptCaptureIds would hold only the newest record's id; the cursor
    // must keep the two older active records read.
    await seedDreamCheckpoint(dataDir, "capture-scan-project", "light", {
      captureCursor: { id: String(newest.id), createdAt: String(newest.createdAt) },
      lastAttemptCaptureIds: [String(newest.id)],
    });
    const statusFake = createFakePi();
    piDualMemExtension(statusFake.api, { agentDir, cwd: root });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "capture-attempted-session" });
    await statusFake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionCtx,
    );
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");
    const folded = stripAnsi(component.render(120).join("\n"));
    expect(folded).not.toContain("capture");
  });
  it("omits provisional pending and legacy refused from status actions", async () => {
    const { root, fake, ctx } = await setup(
      { dream: { model: { provider: "test", id: "dream-1" } } },
      {
        openDreamRuntime: fakeDreamRuntimeOpener(async () => {
          return JSON.stringify({
            report: "One pnpm candidate.",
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
        }),
      },
    );
    await emitUser(fake, ctx, "We prefer pnpm everywhere");
    await runCommand(fake, ctx, "dream-nightly");
    await waitForDream(ctx);
    const rejected = await resolvePendingViaPanel(fake, ctx, "reject");
    expect(rejected.message).toContain("Rejected pending write");

    const sessionCtx = createFakeContext({ cwd: root, sessionId: "capture-refused-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const component = sessionCtx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    if (component === undefined) throw new Error("missing status widget component");
    expect(component.handleMouse?.(createMouseEvent())).toEqual({ handled: true });
    const expanded = stripAnsi(component.render(120).join("\n"));
    expect(expanded).not.toContain("legacy refused");
    expect(expanded).not.toContain("provisional pending");
    expect(expanded).not.toContain("capture");
  });

  it("treats curate.maxPending as an advisory backlog warning while still running and scanning new captures", async () => {
    let calls = 0;
    const { dataDir, fake, ctx } = await setup(
      {
        curate: { maxPending: 1 },
        dream: {
          model: { provider: "test", id: "dream-1" },
        },
      },
      {
        openDreamRuntime: fakeDreamRuntimeOpener(async () => {
          calls += 1;
          return JSON.stringify({
            report: `Dream run ${calls}.`,
            candidates: [
              {
                action: "upsert",
                scope: "global",
                category: "convention",
                name: `candidate-${calls}`,
                description: `candidate ${calls}`,
                content: `Use candidate ${calls}.`,
              },
            ],
          });
        }),
      },
    );
    await emitUser(fake, ctx, "First preference");
    await runCommand(fake, ctx, "dream-nightly");
    const first = await waitForDream(ctx);
    expect(first.message).toContain("Dream report:");
    expect(calls).toBe(1);

    await emitUser(fake, ctx, "Second preference");
    ctx.testUi.notifications.length = 0;
    await runCommand(fake, ctx, "dream-nightly");
    const second = await waitForDream(ctx);
    expect(second.message).toContain("Dream report:");
    expect(calls).toBe(2);

    const status = await runCommand(fake, ctx, "status");
    expect(status.message).toContain("pending: 2 (shared 2 · local 0)");
    expect(status.message).toContain(
      "pending dream backlog: 2 candidates at or above curate.maxPending (1); dream runs still queue new proposals",
    );

    const activeAfter = (await listFiles(join(dataDir, "captures"))).filter(
      (file) => !file.includes("archive") && file.endsWith(".json"),
    );
    expect(activeAfter).toHaveLength(2);
    const archived = (await listFiles(join(dataDir, "captures"))).filter(
      (file) => file.endsWith(".json") && file.includes("archive"),
    );
    expect(archived).toEqual([]);

    const reportFiles = (await listFiles(join(dataDir, "dreams"))).filter((file) =>
      file.endsWith(".md"),
    );
    const reportTexts = await Promise.all(reportFiles.map((file) => readFile(file, "utf8")));
    expect(
      reportTexts.some(
        (text) =>
          text.includes("- pending: 2 / 1 (shared 2 · local 0)") &&
          text.includes(
            "warning: pending dream backlog: 2 candidates at or above curate.maxPending (1); dream runs still queue new proposals",
          ),
      ),
    ).toBe(true);
  });
});
