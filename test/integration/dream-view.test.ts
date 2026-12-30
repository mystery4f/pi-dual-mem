/**
 * Integration tests for `/dual-mem dream-view`: opens the panel from command
 * completion, lists real pi-durable project storage, renders entries and
 * checkpoint metadata, closes on Escape and never writes or mutates durable
 * files.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDurableDreamRuntime } from "../../src/dream-durable.js";
import type { DreamCheckpoint } from "../../src/dream-journal.js";
import { DREAM_PROPOSAL_TOOL_NAMES } from "../../src/dream-prompt.js";
import { createDreamToolExtension } from "../../src/dream-tools.js";
import type { DreamRunInput } from "../../src/dream-validation.js";
import piDualMemExtension from "../../src/index.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ESC = String.fromCharCode(27);

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

interface PanelHandle {
  render(width: number): string[];
  handleInput(data: string): void;
  readonly isFinished: boolean;
}

async function setup(extraConfig: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-dream-view-it-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...extraConfig });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const ctx = createFakeContext({ cwd: root, sessionId: "dream-view-session" });
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
    getArgumentCompletions(prefix: string): { value: string }[] | null;
  };
  return { root, dataDir, fake, ctx, command };
}

async function snapshotData(dataDir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.set(path, (await readFile(path)).toString("base64"));
    }
  };
  await walk(dataDir);
  return files;
}

function fakeModels(reply: () => string): { models: unknown } {
  const model = {
    provider: "fake",
    id: "m",
    name: "fake",
    api: "openai-completions",
    baseUrl: "http://localhost",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 8_192,
  };
  const models = {
    getProviders: () => [],
    getProvider: () => undefined,
    getModels: () => [model],
    getModel: (provider: string, id: string) =>
      provider === "fake" && id === "m" ? { ...model, id } : undefined,
    getModelsOfType: () => [],
    getModelOfType: () => undefined,
    getAllModels: () => [model],
    refresh: async () => ({}),
    checkAuth: async () => undefined,
    getAvailable: async () => [model],
    getAvailableOfType: async () => [],
    getAllAvailable: async () => [model],
    getAuth: async () => undefined,
    login: async () => {
      throw new Error("no");
    },
    logout: async () => undefined,
    stream: () => {
      throw new Error("no");
    },
    complete: async () => {
      throw new Error("no");
    },
    streamSimple: () => {
      const answer = {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-finish-1",
            name: DREAM_PROPOSAL_TOOL_NAMES.finishDream,
            arguments: { report: reply() },
          },
        ],
        api: "openai-completions",
        provider: "fake",
        model: "m",
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: Date.now(),
      };
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: "start", partial: answer };
          yield { type: "done", reason: "toolUse", message: answer };
        },
        async result() {
          return answer;
        },
      };
    },
    completeSimple: async () => {
      throw new Error("no");
    },
    streamDeferred: () => {
      throw new Error("no");
    },
    fetchDeferred: async () => {
      throw new Error("no");
    },
    cancelDeferred: async () => undefined,
    generateImages: async () => {
      throw new Error("no");
    },
    classify: async () => {
      throw new Error("no");
    },
  };
  return { models };
}

const projectKey = "github.com/org/demo";
const checkpoint: DreamCheckpoint = {
  version: 1,
  projectKey,
  rounds: 2,
  lastSuccessAt: "2026-12-17T00:00:00.000Z",
  lastScannedIds: ["cap-1"],
  pendingArchive: [],
  updatedAt: "2026-12-17T01:00:00.000Z",
};

const runInput: DreamRunInput = {
  projectKey,
  projectRoot: "/project",
  history: [],
  window: [],
  windowIds: new Set(),
  total: 0,
  outsideWindow: 0,
  unreadable: 0,
  libraries: [],
  findings: { duplicates: [], nearDuplicates: [], neverUsed: [], stale: [], overBudget: [] },
  activeDomains: [],
  definedDomains: [],
  candidateSummaries: [],
  checkpoint,
};

async function seedDurableTranscript(dataDir: string): Promise<string> {
  const directory = join(dataDir, "dream-durable", encodeProjectKey(projectKey));
  const runtime = await openDurableDreamRuntime({
    directory,
    projectKey,
    model: { provider: "fake", id: "m" },
    models: fakeModels(() => "durable dream report").models as never,
    dreamTools: {
      state: {
        proposals: {
          validate: async () => {
            throw new Error("unexpected validate in report-only integration seed");
          },
          create: async () => {
            throw new Error("unexpected create in report-only integration seed");
          },
          withdraw: async () => {
            throw new Error("unexpected withdraw in report-only integration seed");
          },
        },
      },
      createExtension: createDreamToolExtension,
    },
  });
  try {
    await runtime.checkpointStore.save(projectKey, checkpoint);
    await runtime.executor.run(runInput);
  } finally {
    await runtime.close();
  }
  return directory;
}

describe("/dual-mem dream-view", () => {
  it("lists a real durable project, opens its read-only transcript and closes on Escape", async () => {
    const { dataDir, ctx, command } = await setup();
    await seedDurableTranscript(dataDir);
    const before = await snapshotData(dataDir);

    const running = command.handler("dream-view", ctx as unknown as ExtensionCommandContext);
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBe(1), { timeout: 5_000 });
    const panel = ctx.testUi.customComponents[0] as PanelHandle;
    const list = stripAnsi(panel.render(100).join("\n"));
    expect(list).toContain("Dream transcripts (1)");
    expect(list).toContain(encodeProjectKey(projectKey));
    expect(list.replace(/[\s│]/gu, "")).toContain(join(dataDir, "dream-durable"));
    for (const line of panel.render(100)) expect(visibleWidth(line)).toBeLessThanOrEqual(100);

    panel.handleInput("\r");
    await vi.waitFor(() => expect(stripAnsi(panel.render(100).join("\n"))).toContain("Entries ("), {
      timeout: 5_000,
    });
    const detail = stripAnsi(panel.render(100).join("\n"));
    expect(detail).toContain(`Project: ${projectKey}`);
    expect(detail).toContain("Checkpoints (1)");
    expect(detail).toContain("rounds 2");
    expect(detail).toContain("Entries (");
    expect(detail).not.toContain("No conversation entries.");
    expect(detail).toContain("Dream prompt · input (not a model action)");
    panel.handleInput("G");
    expect(stripAnsi(panel.render(100).join("\n"))).toContain("Quoted data from <run-header>");
    panel.handleInput("i");
    expect(stripAnsi(panel.render(100).join("\n"))).toContain("pi.");

    panel.handleInput("\x1b");
    await running;
    expect(panel.isFinished).toBe(true);
    const after = await snapshotData(dataDir);
    expect([...after.entries()]).toEqual([...before.entries()]);
  });

  it("lists the configured current project first", async () => {
    const { dataDir, ctx, command } = await setup({ project: { key: projectKey } });
    await seedDurableTranscript(dataDir);
    const otherKey = "github.com/org/aaa";
    await mkdir(join(dataDir, "dream-durable", encodeProjectKey(otherKey)), { recursive: true });

    const running = command.handler("dream-view", ctx as unknown as ExtensionCommandContext);
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBe(1), { timeout: 5_000 });
    const panel = ctx.testUi.customComponents[0] as PanelHandle;
    const list = stripAnsi(panel.render(100).join("\n"));
    expect(list.indexOf(encodeProjectKey(projectKey))).toBeLessThan(
      list.indexOf(encodeProjectKey(otherKey)),
    );

    panel.handleInput("\r");
    await vi.waitFor(
      () => expect(stripAnsi(panel.render(100).join("\n"))).toContain(`Project: ${projectKey}`),
      {
        timeout: 5_000,
      },
    );
    panel.handleInput("\x1b");
    await running;
  });

  it("opens the panel for empty storage and writes nothing", async () => {
    const { dataDir, ctx, command } = await setup();
    const before = await snapshotData(dataDir);
    const running = command.handler("dream-view", ctx as unknown as ExtensionCommandContext);
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBe(1), { timeout: 5_000 });
    const panel = ctx.testUi.customComponents[0] as PanelHandle;
    const text = stripAnsi(panel.render(90).join("\n"));
    expect(text).toContain("Dream transcripts (0)");
    expect(text).toContain("No durable dream transcripts found.");
    expect(text).toContain("Run /dual-mem dream-nightly to create one.");
    panel.handleInput("\x1b");
    await running;
    expect(await readdir(join(dataDir, "dream-durable")).catch(() => null)).toBeNull();
    expect([...(await snapshotData(dataDir)).entries()]).toEqual([...before.entries()]);
  });

  it("handles a damaged durable project without throwing or mutating files", async () => {
    const { dataDir, ctx, command } = await setup();
    const brokenDir = join(dataDir, "dream-durable", "broken-project");
    await mkdir(brokenDir, { recursive: true });
    await writeFile(join(brokenDir, "main.jsonl"), "{not json\n", "utf8");
    const before = await snapshotData(dataDir);

    const running = command.handler("dream-view", ctx as unknown as ExtensionCommandContext);
    await vi.waitFor(() => expect(ctx.testUi.customComponents.length).toBe(1), { timeout: 5_000 });
    const panel = ctx.testUi.customComponents[0] as PanelHandle;
    expect(stripAnsi(panel.render(90).join("\n"))).toContain("broken-project");
    panel.handleInput("\r");
    await vi.waitFor(
      () => {
        const text = stripAnsi(panel.render(90).join("\n"));
        expect(text).not.toContain("Loading transcript…");
      },
      { timeout: 5_000 },
    );
    const detail = stripAnsi(panel.render(90).join("\n"));
    expect(detail).toMatch(/Entries \(|Could not read durable dream transcript/);
    panel.handleInput("b");
    panel.handleInput("\x1b");
    await running;
    const after = await snapshotData(dataDir);
    expect([...after.entries()]).toEqual([...before.entries()]);
  });

  it("offers dream-view in command completion", async () => {
    const { command } = await setup();
    const values = (command.getArgumentCompletions("") ?? []).map((item) => item.value);
    expect(values).toContain("dream-view");
    expect(command.getArgumentCompletions("dream-")?.map((item) => item.value)).toEqual([
      "dream-nightly",
      "dream-session-end",
      "dream-say",
      "dream-retry",
      "dream-reset",
      "dream-view",
      "dream-stats",
    ]);
  });
});
