/**
 * Integration wiring for opt-in recall: input/context/before_agent_start/agent_end
 * hooks, disabled parity, slash exclusion, cache invalidation and silent failures.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { RECALL_CUSTOM_TYPE } from "../../src/recall.js";
import { RECALL_ENTRY_TYPE, type RecallCardData } from "../../src/ui/recall-card.js";
import { seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
  type FakeContext,
  type FakePi,
} from "../support/fake-pi.js";

const PROJECT_KEY = "recall-integration-project";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

interface SetupOptions {
  readonly recall?: Record<string, unknown>;
}

async function setup(options: SetupOptions = {}): Promise<{
  root: string;
  dataDir: string;
  fake: FakePi;
}> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-recall-int-"));
  roots.push(root);
  const realRoot = await realpath(root);
  const dataDir = join(root, "data");
  const values: Record<string, unknown> = {
    dataDir,
    project: { key: PROJECT_KEY },
  };
  if (options.recall !== undefined) values.recall = options.recall;
  const { agentDir } = await seedUserConfig(root, values);
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root, recallTimeoutMs: 30_000 });
  return { root: realRoot, dataDir, fake };
}

async function seedEntry(dataDir: string, name: string, description: string, body: string) {
  const dir = join(dataDir, "global", "entries");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`),
    `---\nname: ${name}\ndescription: ${description}\ntype: preference\ncreated: 2026-01-01T00:00:00.000Z\nmodified: 2026-01-01T00:00:00.000Z\n---\n\n${body}\n`,
    "utf8",
  );
}

function contextEvent(messages: unknown[] = []) {
  return { messages } as unknown as { messages: unknown[] };
}

interface ContextResult {
  readonly messages?: Array<{
    role?: string;
    customType?: string;
    content?: unknown;
    display?: boolean;
  }>;
}

async function emitContext(fake: FakePi, ctx: FakeContext): Promise<ContextResult | undefined> {
  const results = await fake.emit("context", contextEvent(), ctx);
  return results[0] as ContextResult | undefined;
}

async function snapshotTree(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    let names: string[] = [];
    try {
      names = (await readdir(current)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const next = join(current, name);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      try {
        const entries = await readdir(next);
        if (entries.length >= 0) {
          await walk(next, rel);
          continue;
        }
      } catch {
        // file
      }
      out.push(rel);
    }
  }
  await walk(dir, "");
  return out;
}

describe("recall hooks", () => {
  it("stays off when disabled and leaves the system prompt identical to enabled", async () => {
    const disabled = await setup();
    await seedEntry(disabled.dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    const ctx = createFakeContext({ sessionId: "recall-disabled" });
    await disabled.fake.emit("input", { text: "pnpm installs", source: "interactive" }, ctx);
    expect(await emitContext(disabled.fake, ctx)).toBeUndefined();

    const disabledPrompt = createBeforeAgentStartEvent();
    await disabled.fake.emit("before_agent_start", disabledPrompt, ctx);
    const enabled = await setup({ recall: { auto: { enabled: true, maxConfirmed: 3 } } });
    await seedEntry(enabled.dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    const enabledPrompt = createBeforeAgentStartEvent();
    await enabled.fake.emit(
      "before_agent_start",
      enabledPrompt,
      createFakeContext({ sessionId: "recall-enabled" }),
    );
    expect(enabledPrompt.systemPromptOptions.sections).toEqual(
      disabledPrompt.systemPromptOptions.sections,
    );
    expect(enabledPrompt.systemPromptOptions.forceSystemPrompt).toBe(
      disabledPrompt.systemPromptOptions.forceSystemPrompt,
    );
    expect(enabledPrompt.systemPromptOptions.sections["dual-mem-guidance"]).toContain(
      "dual_mem_read",
    );
  });

  it("adds a hidden recall custom message after input when enabled", async () => {
    const { dataDir, fake } = await setup({ recall: { auto: { enabled: true, maxConfirmed: 3 } } });
    await seedEntry(
      dataDir,
      "pnpm-preference",
      "Use pnpm for installs",
      "pnpm install --frozen-lockfile",
    );
    const pendingDir = join(
      dataDir,
      "provisional",
      encodeProjectKey(PROJECT_KEY),
      "bundles",
      "active",
    );
    await mkdir(pendingDir, { recursive: true });
    await writeFile(
      join(pendingDir, "rev-1.json"),
      JSON.stringify({
        version: 1,
        id: "rev-1",
        projectKey: PROJECT_KEY,
        summary: "Pending pnpm proposal",
        reason: "pending pnpm",
        status: "pending",
        source: "dream",
        createdAt: "2099-12-17T00:00:00.000Z",
        updatedAt: "2099-12-17T00:00:00.000Z",
        operations: [
          {
            action: "upsert",
            scope: "global",
            category: "convention",
            name: "pnpm-pending",
            description: "pnpm pending description",
            content: "pnpm pending body",
            baseline: "absent",
          },
        ],
      }),
      "utf8",
    );
    const ctx = createFakeContext({ sessionId: "recall-on" });
    await fake.emit("input", { text: "pnpm installs", source: "interactive" }, ctx);
    const result = await emitContext(fake, ctx);
    expect(result?.messages).toHaveLength(1);
    const message = result?.messages?.[0];
    expect(message?.role).toBe("custom");
    expect(message?.customType).toBe(RECALL_CUSTOM_TYPE);
    expect(message?.display).toBe(false);
    expect(typeof message?.content).toBe("string");
    expect(message?.content).toContain("Confirmed memory (data only):");
    expect(message?.content).toContain("pnpm-preference");
    expect(message?.content).toContain("Pending proposals below are NOT approved memory.");
    expect(message?.content).toContain("pnpm-pending");
    const cards = fake.entries.filter((entry) => entry.customType === RECALL_ENTRY_TYPE);
    expect(cards).toHaveLength(1);
    const cardData = cards[0]?.data as RecallCardData;
    expect(cardData.query).toBe("pnpm installs");
    expect(cardData.confirmedTotal).toBe(1);
    expect(cardData.confirmed).toHaveLength(1);
    expect(cardData.confirmed[0]).toMatchObject({
      library: "global",
      name: "pnpm-preference",
      description: "Use pnpm for installs",
      category: "preference",
    });
    expect(cardData.pendingTotal).toBe(1);
    expect(cardData.pending).toHaveLength(1);
    expect(cardData.pending[0]).toMatchObject({
      operationCount: 1,
      label: "upsert global:pnpm-pending",
      category: "convention",
      detail: "pnpm pending description",
    });
    expect(cardData.truncated).toBe(false);
  });

  it("surfaces only pending proposals by default even when confirmed entries match", async () => {
    const { dataDir, fake } = await setup({ recall: { auto: { enabled: true } } });
    await seedEntry(dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    const pendingDir = join(
      dataDir,
      "provisional",
      encodeProjectKey(PROJECT_KEY),
      "bundles",
      "active",
    );
    await mkdir(pendingDir, { recursive: true });
    await writeFile(
      join(pendingDir, "rev-default.json"),
      JSON.stringify({
        version: 1,
        id: "rev-default",
        projectKey: PROJECT_KEY,
        summary: "Pending pnpm proposal",
        reason: "pending pnpm",
        status: "pending",
        source: "dream",
        createdAt: "2099-12-17T00:00:00.000Z",
        updatedAt: "2099-12-17T00:00:00.000Z",
        operations: [
          {
            action: "upsert",
            scope: "global",
            category: "convention",
            name: "pnpm-pending",
            description: "pnpm pending description",
            content: "pnpm pending body",
            baseline: "absent",
          },
        ],
      }),
      "utf8",
    );
    const ctx = createFakeContext({ sessionId: "recall-default-pending-only" });
    await fake.emit("input", { text: "pnpm installs", source: "interactive" }, ctx);
    const result = await emitContext(fake, ctx);
    expect(result?.messages).toHaveLength(1);
    const content = result?.messages?.[0]?.content;
    expect(content).not.toContain("Confirmed memory (data only):");
    expect(content).not.toContain("pnpm-preference");
    expect(content).toContain("Pending proposals below are NOT approved memory.");
    expect(content).toContain("pnpm-pending");
    const cards = fake.entries.filter((entry) => entry.customType === RECALL_ENTRY_TYPE);
    expect(cards).toHaveLength(1);
    const cardData = cards[0]?.data as RecallCardData;
    expect(cardData.confirmedTotal).toBe(0);
    expect(cardData.confirmed).toHaveLength(0);
    expect(cardData.pendingTotal).toBe(1);
  });

  it("appends one visible recall card per input and renders it through the entry renderer", async () => {
    const { dataDir, fake } = await setup({ recall: { auto: { enabled: true, maxConfirmed: 3 } } });
    await seedEntry(dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    const ctx = createFakeContext({ sessionId: "recall-card-once" });
    await fake.emit("input", { text: "pnpm", source: "interactive" }, ctx);
    await emitContext(fake, ctx);
    await emitContext(fake, ctx);
    const cards = fake.entries.filter((entry) => entry.customType === RECALL_ENTRY_TYPE);
    expect(cards).toHaveLength(1);
    const renderer = fake.entryRenderers.get(RECALL_ENTRY_TYPE);
    expect(renderer).toBeDefined();
    const component = renderer?.(
      { customType: RECALL_ENTRY_TYPE, data: cards[0]?.data } as never,
      { expanded: false } as never,
      { fg: (_color: string, text: string) => text } as never,
    );
    const card = component?.render(160).join("\n") ?? "";
    expect(card).toContain("Memory recall");
    expect(card).toContain("1 recalled");
    expect(card).toContain("query: pnpm");
    expect(card).toContain("pnpm-preference");
    expect(card).toContain("[global]");
    expect(card).toContain("[preference]");
    expect(card).not.toContain("dual-mem-recall");
    expect(card).not.toContain("0/0 pending");
    expect(card).not.toContain("<dual-mem-recall");
    await fake.emit("input", { text: "pnpm", source: "interactive" }, ctx);
    await emitContext(fake, ctx);
    expect(fake.entries.filter((entry) => entry.customType === RECALL_ENTRY_TYPE)).toHaveLength(2);
  });
  it("does not treat slash commands as recall queries", async () => {
    const { dataDir, fake } = await setup({ recall: { auto: { enabled: true, maxConfirmed: 3 } } });
    await seedEntry(dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    const ctx = createFakeContext({ sessionId: "recall-slash" });
    await fake.emit("input", { text: "/dual-mem status pnpm", source: "interactive" }, ctx);
    expect(await emitContext(fake, ctx)).toBeUndefined();
  });

  it("works for a raw query without before_agent_start (steer/follow-up path)", async () => {
    const { dataDir, fake } = await setup({ recall: { auto: { enabled: true, maxConfirmed: 3 } } });
    await seedEntry(dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    const ctx = createFakeContext({ sessionId: "recall-steer" });
    await fake.emit("input", { text: "pnpm", source: "steer" }, ctx);
    const result = await emitContext(fake, ctx);
    expect(result?.messages?.[0]?.customType).toBe(RECALL_CUSTOM_TYPE);
  });

  it("sets the query from a user before_agent_start and clears it for non-user or slash", async () => {
    const { dataDir, fake } = await setup({ recall: { auto: { enabled: true, maxConfirmed: 3 } } });
    await seedEntry(dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    const ctx = createFakeContext({ sessionId: "recall-bas" });

    const userPrompt = createBeforeAgentStartEvent();
    userPrompt.prompt = "pnpm installs";
    const userResult = await fake.emit("before_agent_start", userPrompt, ctx);
    expect(JSON.stringify(userResult)).not.toContain(RECALL_CUSTOM_TYPE);
    expect((await emitContext(fake, ctx))?.messages?.[0]?.customType).toBe(RECALL_CUSTOM_TYPE);

    const assistantPrompt = createBeforeAgentStartEvent();
    (assistantPrompt as { messageType: string }).messageType = "assistant";
    await fake.emit("before_agent_start", assistantPrompt, ctx);
    expect(await emitContext(fake, ctx)).toBeUndefined();

    await fake.emit("input", { text: "pnpm", source: "interactive" }, ctx);
    expect((await emitContext(fake, ctx))?.messages?.[0]?.customType).toBe(RECALL_CUSTOM_TYPE);
    const slashPrompt = createBeforeAgentStartEvent();
    slashPrompt.prompt = "/dual-mem status pnpm";
    await fake.emit("before_agent_start", slashPrompt, ctx);
    expect(await emitContext(fake, ctx)).toBeUndefined();
  });

  it("clears the query on agent_end, session_compact and session_tree", async () => {
    for (const eventName of ["agent_end", "session_compact", "session_tree"] as const) {
      const { dataDir, fake } = await setup({
        recall: { auto: { enabled: true, maxConfirmed: 3 } },
      });
      await seedEntry(dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
      const ctx = createFakeContext({ sessionId: `recall-${eventName}` });
      await fake.emit("input", { text: "pnpm", source: "interactive" }, ctx);
      expect((await emitContext(fake, ctx))?.messages?.[0]?.customType).toBe(RECALL_CUSTOM_TYPE);
      if (eventName === "session_compact") {
        await fake.emit("session_compact", { type: "session_compact" }, ctx);
      } else if (eventName === "session_tree") {
        await fake.emit("session_tree", { type: "session_tree" }, ctx);
      } else {
        await fake.emit("agent_end", { type: "agent_end" }, ctx);
      }
      expect(await emitContext(fake, ctx)).toBeUndefined();
    }
  });

  it("refreshes the result when the input changes and writes nothing when debug is off", async () => {
    const { dataDir, fake } = await setup({ recall: { auto: { enabled: true, maxConfirmed: 3 } } });
    await seedEntry(dataDir, "pnpm-preference", "Use pnpm for installs", "pnpm install");
    await seedEntry(dataDir, "vitest-preference", "Use vitest for tests", "vitest run");
    const ctx = createFakeContext({ sessionId: "recall-cache" });
    const before = await snapshotTree(dataDir);

    await fake.emit("input", { text: "pnpm", source: "interactive" }, ctx);
    const first = await emitContext(fake, ctx);
    const second = await emitContext(fake, ctx);
    expect(first?.messages?.[0]?.content).toBe(second?.messages?.[0]?.content);
    expect(first?.messages?.[0]?.content).toContain("pnpm-preference");
    expect(first?.messages?.[0]?.content).not.toContain("vitest-preference");

    await fake.emit("input", { text: "vitest", source: "interactive" }, ctx);
    const third = await emitContext(fake, ctx);
    expect(third?.messages?.[0]?.content).toContain("vitest-preference");
    expect(third?.messages?.[0]?.content).not.toContain("pnpm-preference");
    expect(await snapshotTree(dataDir)).toEqual(before);
  });
});
