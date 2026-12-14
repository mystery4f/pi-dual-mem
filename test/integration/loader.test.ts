/**
 * The real pi extension loader runs factories with throwing action stubs.
 * These tests guard that the factory only registers and that settings are
 * resolved later, from a bound runtime.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { MEMORY_GUIDANCE } from "../../src/injection.js";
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

describe("pi extension loading", () => {
  it("loads the real entry through pi's loader with an empty error list", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-loader-"));
    roots.push(root);
    const entry = fileURLToPath(new URL("../../src/index.ts", import.meta.url));

    const result = await discoverAndLoadExtensions([entry], root, join(root, "agent"));

    expect(result.errors).toEqual([]);
    expect(result.extensions).toHaveLength(1);
    const extension = result.extensions[0];
    expect(extension?.tools.has("dual_mem_upsert")).toBe(true);
    expect(extension?.tools.has("dual_mem_move")).toBe(true);
    expect(extension?.handlers.get("before_agent_start")?.length).toBeGreaterThan(0);
  });

  it("does not touch action methods while the factory runs", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-strict-"));
    roots.push(root);
    const { agentDir } = await seedUserConfig(root, { dataDir: join(root, "data") });
    const fake = createFakePi({}, { strictFactory: true });

    expect(() => piDualMemExtension(fake.api, { agentDir, cwd: root })).not.toThrow();
    expect(fake.tools.has("dual_mem_upsert")).toBe(true);
    expect(fake.commands.has("dual-mem")).toBe(true);

    fake.markReady();
    const ctx = createFakeContext({ cwd: root, sessionId: "strict-factory-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, ctx);

    expect(event.systemPromptOptions.sections["dual-mem-guidance"]).toBe(MEMORY_GUIDANCE);
    expect(event.systemPromptOptions.sections["dual-mem-global"]).toBe("");
  });
});

describe("frozen system prompt", () => {
  it("appends memory sections when an earlier handler froze the prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-frozen-"));
    roots.push(root);
    const { agentDir } = await seedUserConfig(root, { dataDir: join(root, "data") });
    const fake = createFakePi();
    fake.api.on("before_agent_start", (() => ({ systemPrompt: "FROZEN" })) as never);
    piDualMemExtension(fake.api, { agentDir, cwd: root });
    fake.markReady();
    const ctx = createFakeContext({ cwd: root, sessionId: "frozen-session" });
    const event = createBeforeAgentStartEvent();

    const results = await fake.emit("before_agent_start", event, ctx);
    const last = results.at(-1) as { systemPrompt?: string } | undefined;
    expect(last?.systemPrompt?.startsWith("FROZEN\n\n")).toBe(true);
    expect(last?.systemPrompt).toContain("<dual-mem-guidance>");
    expect(last?.systemPrompt?.endsWith("</dual-mem-guidance>")).toBe(true);
    expect(last?.systemPrompt?.match(/<dual-mem-guidance>/g)).toHaveLength(1);
  });

  it("keeps the sections path when no earlier handler froze the prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-unfrozen-"));
    roots.push(root);
    const { agentDir } = await seedUserConfig(root, { dataDir: join(root, "data") });
    const fake = createFakePi();
    piDualMemExtension(fake.api, { agentDir, cwd: root });
    fake.markReady();
    const ctx = createFakeContext({ cwd: root, sessionId: "unfrozen-session" });
    const event = createBeforeAgentStartEvent();

    const results = await fake.emit("before_agent_start", event, ctx);
    expect(results[0]).toBeUndefined();
    expect(event.systemPromptOptions.sections["dual-mem-global"]).toBe("");
    expect(event.systemPromptOptions.sections["dual-mem-domains"]).toBe("");
    expect(event.systemPromptOptions.sections["dual-mem-guidance"]).toBe(MEMORY_GUIDANCE);
  });

  it("does not append a section the frozen prompt already contains in full", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-refrozen-"));
    roots.push(root);
    const { agentDir } = await seedUserConfig(root, { dataDir: join(root, "data") });
    const fake = createFakePi();
    // The same extension loaded twice, or an earlier handler that rendered the section.
    const already = `FROZEN\n\n<dual-mem-guidance>\n${MEMORY_GUIDANCE}\n</dual-mem-guidance>`;
    fake.api.on("before_agent_start", (() => ({ systemPrompt: already })) as never);
    piDualMemExtension(fake.api, { agentDir, cwd: root });
    fake.markReady();
    const ctx = createFakeContext({ cwd: root, sessionId: "refrozen-session" });
    const event = createBeforeAgentStartEvent();

    const results = await fake.emit("before_agent_start", event, ctx);

    expect(results.at(-1)).toBeUndefined();
    expect(event.systemPromptOptions.forceSystemPrompt).toBe(already);
  });

  it("appends only the sections the frozen prompt lacks", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-partly-frozen-"));
    roots.push(root);
    await mkdir(join(root, "data", "global"), { recursive: true });
    await writeFile(join(root, "data", "global", "MEMORY.md"), "- [preference] numbered options\n");
    const { agentDir } = await seedUserConfig(root, { dataDir: join(root, "data") });
    const fake = createFakePi();
    const frozen =
      "FROZEN\n\n<dual-mem-global>\n- [preference] numbered options\n</dual-mem-global>";
    fake.api.on("before_agent_start", (() => ({ systemPrompt: frozen })) as never);
    piDualMemExtension(fake.api, { agentDir, cwd: root });
    fake.markReady();
    const ctx = createFakeContext({ cwd: root, sessionId: "partly-frozen-session" });
    const event = createBeforeAgentStartEvent();

    const results = await fake.emit("before_agent_start", event, ctx);

    const last = results.at(-1) as { systemPrompt?: string } | undefined;
    expect(last?.systemPrompt).toBe(
      `${frozen}\n\n<dual-mem-guidance>\n${MEMORY_GUIDANCE}\n</dual-mem-guidance>`,
    );
  });

  it("still appends a section the frozen prompt only names in prose", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-tag-mention-"));
    roots.push(root);
    const { agentDir } = await seedUserConfig(root, { dataDir: join(root, "data") });
    const fake = createFakePi();
    const frozen = "FROZEN: the <dual-mem-guidance> section is described in AGENTS.md.";
    fake.api.on("before_agent_start", (() => ({ systemPrompt: frozen })) as never);
    piDualMemExtension(fake.api, { agentDir, cwd: root });
    fake.markReady();
    const ctx = createFakeContext({ cwd: root, sessionId: "tag-mention-session" });
    const event = createBeforeAgentStartEvent();

    const results = await fake.emit("before_agent_start", event, ctx);

    const last = results.at(-1) as { systemPrompt?: string } | undefined;
    expect(last?.systemPrompt).toBe(
      `${frozen}\n\n<dual-mem-guidance>\n${MEMORY_GUIDANCE}\n</dual-mem-guidance>`,
    );
  });
});
