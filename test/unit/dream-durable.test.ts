import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { CommitOptions, Tx } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import {
  type DreamCheckpoint,
  DreamExecutorError,
  type DreamProgress,
  type DreamRunInput,
} from "../../src/dream.js";
import {
  DREAM_DURABLE_UNAVAILABLE_MESSAGE,
  DurableDreamCheckpointStore,
  DurableDreamExecutor,
  DurableDreamUnavailableError,
  openDurableDreamRuntime,
} from "../../src/dream-durable.js";
import { createDreamToolExtension, type DreamToolState } from "../../src/dream-tools.js";
import { dreamDurableRoot, loadDreamViewProject } from "../../src/dream-view.js";

const checkpoint: DreamCheckpoint = {
  version: 1,
  projectKey: "project",
  rounds: 2,
  lastSuccessAt: "2026-12-17T00:00:00.000Z",
  lastScannedIds: ["cap-1"],
  pendingArchive: [],
  updatedAt: "2026-12-17T01:00:00.000Z",
};

const input: DreamRunInput = {
  projectKey: "project",
  projectRoot: "C:/project",
  history: [],
  window: [],
  windowIds: new Set(),
  total: 0,
  outsideWindow: 0,
  unreadable: 0,
  libraries: [],
  findings: { duplicates: [], neverUsed: [], stale: [], overBudget: [] },
  activeDomains: [],
  definedDomains: [],
  candidateSummaries: [],
  checkpoint,
};

interface CommitProbe {
  active: number;
  maxActive: number;
  delayMs: number;
  failNext: boolean;
  calls: number;
}

function observedLoader(probe: CommitProbe): (specifier: string) => Promise<unknown> {
  return async (specifier: string) => {
    if (specifier === "@earendil-works/pi-durable") {
      const durable = await import("@earendil-works/pi-durable");
      return {
        ...durable,
        Harness: {
          open: async (...args: Parameters<typeof durable.Harness.open>) => {
            const harness = await durable.Harness.open(...args);
            const originalCommit = harness.commit;
            harness.commit = async <T>(
              change: (tx: Tx) => T | Promise<T>,
              context: Context,
              options?: CommitOptions,
            ): Promise<T> => {
              probe.calls += 1;
              probe.active += 1;
              probe.maxActive = Math.max(probe.maxActive, probe.active);
              try {
                if (probe.delayMs > 0) {
                  await new Promise((resolve) => setTimeout(resolve, probe.delayMs));
                }
                if (probe.failNext) {
                  probe.failNext = false;
                  throw new Error("injected durable commit failure");
                }
                return (await originalCommit.call(harness, change, context, options)) as T;
              } finally {
                probe.active -= 1;
              }
            };
            return harness;
          },
        },
      };
    }
    if (specifier === "@earendil-works/pi-durable/storage/jsonl/node") {
      return import("@earendil-works/pi-durable/storage/jsonl/node");
    }
    if (specifier === "@earendil-works/chord/context") {
      return import("@earendil-works/chord/context");
    }
    throw new Error(`Unexpected durable module: ${specifier}`);
  };
}

async function readJsonlSequences(directory: string): Promise<Map<string, number[]>> {
  const sequences = new Map<string, number[]>();
  const files = (await readdir(directory)).filter((name) => name.endsWith(".jsonl")).sort();
  for (const file of files) {
    const lines = (await readFile(join(directory, file), "utf8"))
      .split("\n")
      .filter((line) => line.trim() !== "");
    const seqs = lines.map((line) => {
      const record = JSON.parse(line) as { seq?: unknown };
      expect(typeof record.seq, file).toBe("number");
      return record.seq as number;
    });
    sequences.set(file, seqs);
  }
  return sequences;
}

function expectStrictlyIncreasingSequences(sequences: Map<string, number[]>): void {
  expect(sequences.size).toBeGreaterThan(0);
  for (const [file, seqs] of sequences) {
    expect(seqs.length, file).toBeGreaterThan(0);
    expect(new Set(seqs).size, file).toBe(seqs.length);
    for (let index = 1; index < seqs.length; index += 1) {
      expect(seqs[index], `${file} line ${index + 1}`).toBeGreaterThan(seqs[index - 1] ?? 0);
    }
  }
}

interface FakeCall {
  readonly model: { provider: string; id: string };
  readonly context: { messages?: Array<{ role: string; content: unknown }> };
  readonly options: { cacheRetention?: string; sessionId?: string; reasoning?: string };
}

function fakeModels(reply: (index: number) => string): {
  models: unknown;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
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
  const answerFor = (requested: { provider: string; id: string }, text: string) => ({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: requested.provider,
    model: requested.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  const match = {
    getProviders: () => [],
    getProvider: () => undefined,
    getModels: () => [model],
    getModel: (provider: string, id: string) =>
      provider === "fake" && (id === "m" || id === "m2") ? { ...model, id } : undefined,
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
    streamSimple: (
      requested: { provider: string; id: string },
      context: { messages?: Array<{ role: string; content: unknown }> },
      options: { cacheRetention?: string; sessionId?: string; reasoning?: string },
    ) => {
      const next = calls.length;
      calls.push({ model: requested, context, options });
      const answer = answerFor(requested, reply(next));
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: "start", partial: answer };
          yield { type: "done", reason: "stop", message: answer };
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
  return { models: match, calls };
}

const validReply = '{"report":"hi","candidates":[]}';

describe("pi-durable dream adapter", () => {
  const roots: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true });
    }
  });

  async function tempDir(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-durable-"));
    roots.push(root);
    return root;
  }

  it("fails closed for classes without an open runtime", async () => {
    const executor = new DurableDreamExecutor();
    const error = await executor.run(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as Error).message).toContain(DREAM_DURABLE_UNAVAILABLE_MESSAGE);

    const store = new DurableDreamCheckpointStore();
    await expect(store.load("project")).rejects.toThrow(DREAM_DURABLE_UNAVAILABLE_MESSAGE);
    await expect(store.save("project", checkpoint)).rejects.toThrow(
      DREAM_DURABLE_UNAVAILABLE_MESSAGE,
    );
  });

  it("reports a missing optional package as DurableDreamUnavailableError", async () => {
    const directory = await tempDir();
    const { models } = fakeModels(() => validReply);
    const error = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
      loader: async () => {
        throw Object.assign(new Error("Cannot find package '@earendil-works/pi-durable'"), {
          code: "ERR_MODULE_NOT_FOUND",
        });
      },
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DurableDreamUnavailableError);
    expect((error as Error).message).toContain("Optional dependency @earendil-works/pi-durable");
    expect((error as Error).message).toContain("Install @earendil-works/pi-durable");
  });

  it("runs a durable conversation, persists checkpoints, and keeps sessionId across reopen", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const openOptions = {
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m", thinking: "low" as const },
      models: fake.models as never,
    };

    const first = await openDurableDreamRuntime(openOptions);
    await first.checkpointStore.save("project", checkpoint);
    const loaded = await first.checkpointStore.load("project");
    expect(loaded).toEqual(checkpoint);
    const firstResult = await first.executor.run(input);
    expect(firstResult).toEqual({ report: "hi", proposals: [] });
    await first.close();

    const second = await openDurableDreamRuntime({
      ...openOptions,
      model: { provider: "fake", id: "m2", thinking: "high" },
    });
    try {
      expect(await second.checkpointStore.load("project")).toEqual(checkpoint);
      const secondResult = await new DurableDreamExecutor(second).run(input);
      expect(secondResult.report).toBe("hi");
    } finally {
      await second.close();
    }

    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.options.cacheRetention).toBe("short");
    expect(fake.calls[0]?.options.sessionId).toBeTruthy();
    expect(fake.calls[1]?.options.sessionId).toBe(fake.calls[0]?.options.sessionId);
    expect(fake.calls[0]?.options.reasoning).toBe("low");
    expect(fake.calls[1]?.options.reasoning).toBe("high");
    expect(fake.calls[0]?.model.id).toBe("m");
    expect(fake.calls[1]?.model.id).toBe("m2");
    expect(JSON.stringify(fake.calls[0]?.context.messages)).toContain("project");
  });

  it("mirrors dream progress into the runtime document the dream-view panel reads", async () => {
    const dataDir = await tempDir();
    const directory = join(dreamDurableRoot(dataDir), "github.com__org__project");
    const fake = fakeModels(() => validReply);
    const seen: DreamProgress[] = [];
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      onProgress: (value) => seen.push(value),
    });
    try {
      await runtime.progressRecord?.record({ outcome: "running", stage: "scanning", scanned: 3 });
    } finally {
      await runtime.close();
    }
    expect(seen).toHaveLength(1);
    const loaded = await loadDreamViewProject(directory);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.progress).toEqual({
      outcome: "running",
      stage: "scanning",
      scanned: 3,
      updatedAt: expect.any(String),
    });
  });
  it("maps invalid model output to a validation-stage DreamExecutorError", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => "not json");
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      const error = await runtime.executor.run(input).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DreamExecutorError);
      expect((error as DreamExecutorError).stage).toBe("validation");
    } finally {
      await runtime.close();
    }
  });

  it("checks the prompt context window before calling the model", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      contextWindow: 1,
    });
    try {
      const error = await runtime.executor.run(input).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DreamExecutorError);
      expect((error as DreamExecutorError).stage).toBe("context");
      expect(fake.calls).toHaveLength(0);
    } finally {
      await runtime.close();
    }
  });

  it("aborts an in-flight durable dream wait when the signal aborts", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    let streamSignal: AbortSignal | undefined;
    const models = {
      ...(fake.models as Record<string, unknown>),
      streamSimple: (
        _requested: unknown,
        _context: unknown,
        options?: { signal?: AbortSignal },
      ) => {
        streamSignal = options?.signal;
        return {
          async *[Symbol.asyncIterator]() {},
          async result() {
            return await new Promise<never>((_resolve, reject) => {
              const fail = () => {
                const error = new Error("stream aborted");
                error.name = "AbortError";
                reject(error);
              };
              if (options?.signal?.aborted) fail();
              else options?.signal?.addEventListener("abort", fail, { once: true });
            });
          },
        };
      },
    };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
    });
    try {
      const controller = new AbortController();
      const pending = runtime.executor
        .run(input, undefined, controller.signal)
        .catch((caught: unknown) => caught);
      const deadline = Date.now() + 5_000;
      while (streamSignal === undefined) {
        if (Date.now() >= deadline) throw new Error("timed out waiting for stream");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      controller.abort();
      const error = await pending;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).name).toBe("AbortError");
      expect((error as Error).message).toBe("Dream cancelled.");
      expect(streamSignal?.aborted).toBe(true);
    } finally {
      await runtime.close();
    }
  });

  it("serializes overlapping dream progress commits without JSONL sequence collisions", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const probe: CommitProbe = { active: 0, maxActive: 0, delayMs: 2, failNext: false, calls: 0 };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      loader: observedLoader(probe),
    });
    const progress = runtime.progressRecord;
    expect(progress).toBeDefined();
    if (progress === undefined) {
      await runtime.close();
      return;
    }
    try {
      await Promise.all([
        ...Array.from({ length: 8 }, (_, index) =>
          progress.record({ outcome: "running", stage: "scanning", scanned: index }),
        ),
        runtime.checkpointStore.save("project", checkpoint),
      ]);
    } finally {
      await runtime.close();
    }
    expect(probe.calls).toBe(9);
    expect(probe.maxActive).toBe(1);
    expectStrictlyIncreasingSequences(await readJsonlSequences(directory));
    const loaded = await loadDreamViewProject(directory);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.progress).toEqual({
      outcome: "running",
      stage: "scanning",
      scanned: 7,
      updatedAt: expect.any(String),
    });
  });

  it("keeps a failed progress commit from poisoning later durable commits", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const probe: CommitProbe = { active: 0, maxActive: 0, delayMs: 0, failNext: true, calls: 0 };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      loader: observedLoader(probe),
    });
    const progress = runtime.progressRecord;
    expect(progress).toBeDefined();
    if (progress === undefined) {
      await runtime.close();
      return;
    }
    try {
      await expect(
        progress.record({ outcome: "running", stage: "scanning", scanned: 1 }),
      ).resolves.toBeUndefined();
      await progress.record({ outcome: "running", stage: "scanning", scanned: 2 });
      await runtime.checkpointStore.save("project", checkpoint);
    } finally {
      await runtime.close();
    }
    expect(probe.calls).toBe(3);
    expectStrictlyIncreasingSequences(await readJsonlSequences(directory));
    const loaded = await loadDreamViewProject(directory);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.progress?.scanned).toBe(2);
    const reopened = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      expect(await reopened.checkpointStore.load("project")).toEqual(checkpoint);
    } finally {
      await reopened.close();
    }
  });

  it("waits for queued commits before closing the durable runtime", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const probe: CommitProbe = { active: 0, maxActive: 0, delayMs: 10, failNext: false, calls: 0 };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      loader: observedLoader(probe),
    });
    const save = runtime.checkpointStore.save("project", checkpoint);
    const close = runtime.close();
    await Promise.all([save, close]);
    expect(probe.maxActive).toBe(1);
    expectStrictlyIncreasingSequences(await readJsonlSequences(directory));
    const reopened = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      expect(await reopened.checkpointStore.load("project")).toEqual(checkpoint);
    } finally {
      await reopened.close();
    }
  });

  it("offers the read-only dream tools and runs a tool round before the final answer", async () => {
    const directory = await tempDir();
    const calls: Array<{ context: { messages?: Array<{ role: string; content: unknown }> } }> = [];
    const seenPrompts: string[] = [];
    const toolReplies = ['{"report":"final","candidates":[]}'];
    const base = fakeModels(() => validReply);
    const models = {
      ...(base.models as Record<string, unknown>),
      streamSimple: (
        requested: { provider: string; id: string },
        context: { messages?: Array<{ role: string; content: unknown }> },
      ) => {
        calls.push({ context });
        const step = calls.length - 1;
        if (step === 0) {
          seenPrompts.push(JSON.stringify(context.messages));
          const message = {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "call-1",
                name: "dream_project_context",
                arguments: {},
              },
            ],
            api: "openai-completions",
            provider: requested.provider,
            model: requested.id,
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
              yield { type: "start", partial: message };
              yield { type: "done", reason: "toolUse", message };
            },
            async result() {
              return message;
            },
          };
        }
        const reply = toolReplies[Math.min(step - 1, toolReplies.length - 1)] ?? validReply;
        const message = {
          role: "assistant",
          content: [{ type: "text", text: reply }],
          api: "openai-completions",
          provider: requested.provider,
          model: requested.id,
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: "start", partial: message };
            yield { type: "done", reason: "stop", message };
          },
          async result() {
            return message;
          },
        };
      },
    };
    const toolState: DreamToolState = {};
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
      dreamTools: { state: toolState, createExtension: createDreamToolExtension },
    });
    try {
      const result = await runtime.executor.run(input);
      expect(result.report).toBe("final");
      expect(calls.length).toBeGreaterThanOrEqual(2);
      const toolResult = (calls[1]?.context.messages ?? []).find(
        (message) => message.role === "toolResult",
      );
      expect(JSON.stringify(toolResult)).toContain("projectKey: project");
      expect(seenPrompts[0]).toContain("dream_project_context");
    } finally {
      await runtime.close();
    }
  });
});
