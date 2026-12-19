import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type DreamCheckpoint,
  type DreamCheckpointStore,
  type DreamExecutor,
  DreamExecutorError,
  type DreamProgress,
  type DreamRunInput,
} from "../../src/dream.js";
import {
  createDurableDreamSeams,
  DREAM_DURABLE_UNAVAILABLE_MESSAGE,
  DurableDreamCheckpointStore,
  DurableDreamExecutor,
  DurableDreamUnavailableError,
  openDurableDreamRuntime,
} from "../../src/dream-durable.js";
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

  it("falls back to in-process seams once when durable runtime open fails", async () => {
    const warnings: string[] = [];
    const fallbackStore: DreamCheckpointStore = {
      load: async () => checkpoint,
      save: async () => undefined,
    };
    const fallbackExecutor: DreamExecutor = {
      run: async () => ({ report: "fallback", proposals: [] }),
    };
    let opens = 0;
    const seams = createDurableDreamSeams({
      open: async () => {
        opens += 1;
        throw new DurableDreamUnavailableError("missing durable package");
      },
      fallbackExecutor,
      fallbackCheckpointStore: fallbackStore,
      onFallback: (message) => warnings.push(message),
    });
    expect(await seams.checkpointStore.load("project")).toEqual(checkpoint);
    const result = await seams.executor.run(input);
    expect(result.report).toBe("fallback");
    await seams.checkpointStore.save("project", checkpoint);
    await seams.close();
    expect(opens).toBe(1);
    expect(warnings).toEqual(["missing durable package"]);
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
});
