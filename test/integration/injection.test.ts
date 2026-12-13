import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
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

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-injection-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const fake = createFakePi({ "pi-dual-mem": { dataDir } });
  piDualMemExtension(fake.api);
  return { root, dataDir, fake };
}

describe("global memory injection", () => {
  it("saves a global memory and injects it in a new session", async () => {
    const { dataDir, fake } = await setup();
    const tool = fake.tools.get("dual_mem_upsert");
    expect(tool).toBeDefined();
    const result = await tool?.execute(
      "call-1",
      { scope: "global", category: "preference", content: "以后都用 pnpm" },
      undefined,
      undefined,
      createFakeContext({ sessionId: "session-a" }),
    );
    expect(result?.isError).toBeFalsy();
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).toContain(
      "- [preference] 以后都用 pnpm",
    );

    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, createFakeContext({ sessionId: "session-b" }));
    expect(event.systemPromptOptions.sections["dual-mem-global"]).toContain(
      "- [preference] 以后都用 pnpm",
    );
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toBe("");
    expect(event.systemPromptOptions.sections["dual-mem-guidance"]).toContain(
      "Long-term memory rules:",
    );
    expect(event.systemPromptOptions.sections["dual-mem-guidance"]).toContain("dual_mem_move");
    expect(event.systemPromptOptions.sections["dual-mem-guidance"]).toContain(
      "Never save a log entry",
    );
    expect(event.systemPromptOptions.sections["dual-mem-guidance"]).toContain(
      "every project, on every machine",
    );
  });

  it("keeps both memory sections empty when the library is empty", async () => {
    const { fake } = await setup();
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, createFakeContext({ sessionId: "session-c" }));
    expect(event.systemPromptOptions.sections["dual-mem-global"]).toBe("");
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toBe("");
  });

  it("writes one snapshot entry per session, not per turn", async () => {
    const { fake } = await setup();
    const ctx = createFakeContext({ sessionId: "session-d" });
    const first = createBeforeAgentStartEvent();
    const second = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", first, ctx);
    await fake.emit("before_agent_start", second, ctx);
    expect(
      fake.entries.filter((entry) => entry.customType === "pi-dual-mem:snapshot"),
    ).toHaveLength(1);
  });

  it("saves project memory for the current directory", async () => {
    const { fake, root } = await setup();
    const tool = fake.tools.get("dual_mem_upsert");
    const result = await tool?.execute(
      "call-2",
      { scope: "project", category: "architecture", content: "uses vitest" },
      undefined,
      undefined,
      createFakeContext({ cwd: root, sessionId: "session-e" }),
    );
    expect(result?.isError).toBeFalsy();

    const event = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ cwd: root, sessionId: "session-f" }),
    );
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toContain(
      "- [architecture] uses vitest",
    );
  });
  it("keeps both non-empty sections separate and preserves each entry boundary", async () => {
    const { fake, root } = await setup();
    const tool = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root, sessionId: "session-both" });
    await tool?.execute(
      "both-1",
      { scope: "global", category: "preference", content: "global one" },
      undefined,
      undefined,
      ctx,
    );
    await tool?.execute(
      "both-2",
      { scope: "global", category: "gotcha", content: "global two" },
      undefined,
      undefined,
      ctx,
    );
    await tool?.execute(
      "both-3",
      { scope: "project", category: "architecture", content: "project one" },
      undefined,
      undefined,
      ctx,
    );
    await tool?.execute(
      "both-4",
      { scope: "project", category: "convention", content: "project two" },
      undefined,
      undefined,
      ctx,
    );

    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, ctx);
    expect(event.systemPromptOptions.sections["dual-mem-global"]).toBe(
      "- [preference] global one\n- [gotcha] global two",
    );
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toBe(
      "- [architecture] project one\n- [convention] project two",
    );
  });
});

describe("legacy memory plugin detection", () => {
  it("warns when an old memory tool is still active", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-legacy-"));
    roots.push(root);
    const fake = createFakePi(
      { "pi-dual-mem": { dataDir: join(root, "data") } },
      { activeTools: ["dual_mem_upsert", "memory", "memory_read"] },
    );
    piDualMemExtension(fake.api);
    const ctx = createFakeContext({ sessionId: "session-legacy" });
    await fake.emit("session_start", {}, ctx);

    const warnings = ctx.testUi.notifications.filter(
      (item) => item.type === "warning" && item.message.includes("Legacy memory tools"),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("memory, memory_read");
    expect(warnings[0]?.message).toContain("/tools");
    expect(warnings[0]?.message).toContain("settings.json");
    expect(warnings[0]?.message).toContain("restart pi");
  });

  it("stays quiet when only pi-dual-mem tools are active", async () => {
    const { fake } = await setup();
    const ctx = createFakeContext({ sessionId: "session-clean" });
    await fake.emit("session_start", {}, ctx);
    expect(
      ctx.testUi.notifications.filter((item) => item.message.includes("Legacy memory tools")),
    ).toHaveLength(0);
  });
});
