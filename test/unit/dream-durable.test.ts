import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { CommitOptions, JsonObject, Tx } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import type {
  BundleOperation,
  BundleProposalInput,
  ProposalBundle,
} from "../../src/bundle-store.js";
import type { DreamToolState } from "../../src/dream/tool-state.js";
import {
  DREAM_DURABLE_UNAVAILABLE_MESSAGE,
  DREAM_MAX_TOOL_TURNS,
  DurableDreamCheckpointStore,
  DurableDreamExecutor,
  DurableDreamJournalStore,
  DurableDreamUnavailableError,
  openDurableDreamRuntime as openDurableDreamRuntimeRaw,
} from "../../src/dream-durable.js";
import {
  DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS,
  DREAM_HANDOFF_MAX_CHARS,
  type DreamCheckpoint,
  type DreamJournalEntry,
} from "../../src/dream-journal.js";
import { DREAM_LIGHT_MAX_TOOL_TURNS } from "../../src/dream-mode.js";
import {
  buildDreamInstructions,
  buildDreamPrompt,
  buildDreamRoundRequestBlock,
  DREAM_PROPOSAL_TOOL_NAMES,
} from "../../src/dream-prompt.js";
import type { DreamProposalService } from "../../src/dream-proposals.js";
import type { DreamProgress } from "../../src/dream-run.js";
import { createDreamToolExtension } from "../../src/dream-tools.js";
import { DreamExecutorError, type DreamRunInput } from "../../src/dream-validation.js";
import { dreamDurableRoot, loadDreamViewProject } from "../../src/dream-view.js";

const checkpoint: DreamCheckpoint = {
  version: 1,
  projectKey: "project",
  rounds: 2,
  lastSuccessAt: "2026-12-17T00:00:00.000Z",
  lastScannedIds: ["cap-1"],
  pendingArchive: [],
  captureCursor: { id: "cap-1" },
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
  findings: { duplicates: [], nearDuplicates: [], neverUsed: [], stale: [], overBudget: [] },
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

interface StoredEntry {
  readonly kind?: string;
  readonly model?: readonly { readonly role?: string; readonly content?: unknown }[];
}

async function readJsonlEntries(directory: string): Promise<StoredEntry[]> {
  const entries: StoredEntry[] = [];
  const files = (await readdir(directory)).filter((name) => name.endsWith(".jsonl")).sort();
  for (const file of files) {
    const lines = (await readFile(join(directory, file), "utf8"))
      .split("\n")
      .filter((line) => line.trim() !== "");
    for (const line of lines) {
      const record = JSON.parse(line) as {
        type?: string;
        writes?: Array<{ type?: string; value?: StoredEntry }>;
      };
      if (record.type !== "commit" || !Array.isArray(record.writes)) continue;
      for (const write of record.writes) {
        if (write.type === "entry" && write.value !== undefined) entries.push(write.value);
      }
    }
  }
  return entries;
}

async function readUsageModels(directory: string): Promise<Record<string, unknown> | undefined> {
  let models: Record<string, unknown> | undefined;
  const files = (await readdir(directory)).filter((name) => name.endsWith(".jsonl")).sort();
  for (const file of files) {
    const lines = (await readFile(join(directory, file), "utf8"))
      .split("\n")
      .filter((line) => line.trim() !== "");
    for (const line of lines) {
      const record = JSON.parse(line) as {
        payload?: { content?: { value?: { models?: Record<string, unknown> } } };
      };
      const value = record.payload?.content?.value;
      if (value?.models !== undefined) models = value.models;
    }
  }
  return models;
}

const sampleJournal: DreamJournalEntry = {
  version: 1,
  projectKey: "project",
  updatedAt: "2026-12-20T01:00:00.000Z",
  lastRun: {
    at: "2026-12-20T01:00:00.000Z",
    outcome: "failed",
    model: "fake/m",
    rounds: 2,
    scanned: 3,
    outsideWindow: 1,
    queued: 1,
    duplicates: 0,
    refusedCollision: 0,
    quarantined: 0,
    skipped: 0,
    error: "previous failure detail",
  },
  lastSuccess: {
    at: "2026-12-19T00:00:00.000Z",
    rounds: 2,
    reportExcerpt: "previous report excerpt",
    scanned: 4,
    queued: 2,
  },
};

interface FakeCall {
  readonly model: { provider: string; id: string };
  readonly context: { messages?: Array<{ role: string; content: unknown }> };
  readonly options: { cacheRetention?: string; sessionId?: string; reasoning?: string };
}

function fakeModels(reply: (index: number) => string | Error): {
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
      const replyValue = reply(next);
      const finishReport = replyValue instanceof Error ? undefined : legacyFinishReport(replyValue);
      if (finishReport !== undefined) {
        return assistantToolCall(requested, {
          id: `call-finish-${next + 1}`,
          name: DREAM_PROPOSAL_TOOL_NAMES.finishDream,
          args: { report: finishReport },
        });
      }
      const answer = answerFor(requested, replyValue instanceof Error ? "" : replyValue);
      return {
        async *[Symbol.asyncIterator]() {
          if (replyValue instanceof Error) throw replyValue;
          yield { type: "start", partial: answer };
          yield { type: "done", reason: "stop", message: answer };
        },
        async result() {
          if (replyValue instanceof Error) throw replyValue;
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

function assistantStream(
  _requested: { provider: string; id: string },
  message: {
    role: "assistant";
    content: unknown[];
    stopReason: "stop" | "toolUse";
    api: string;
    provider: string;
    model: string;
    usage: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      totalTokens: number;
      cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
    };
    timestamp: number;
  },
) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "start", partial: message };
      yield { type: "done", reason: message.stopReason, message };
    },
    async result() {
      return message;
    },
  };
}

function assistantText(requested: { provider: string; id: string }, text: string) {
  return assistantStream(requested, {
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
}

function assistantToolCall(
  requested: { provider: string; id: string },
  call: { id: string; name: string; args: Record<string, unknown> },
) {
  return assistantStream(requested, {
    role: "assistant",
    content: [{ type: "toolCall", id: call.id, name: call.name, arguments: call.args }],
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
  });
}

const validReply = '{"report":"hi","candidates":[]}';

function legacyFinishReport(reply: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(reply);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "report" in parsed &&
      typeof (parsed as { report?: unknown }).report === "string"
    ) {
      return (parsed as { report: string }).report;
    }
  } catch {
    // Plain text without a finish tool call is invalid tool-mode output.
  }
  return undefined;
}

function defaultProposalService(): DreamProposalService {
  const normalize = (proposal: BundleProposalInput): BundleOperation[] =>
    proposal.operations.map(
      (operation) => ({ ...operation, baseline: "test-baseline" }) as BundleOperation,
    );
  return {
    validate: async (proposal) => ({ ok: true, value: { operations: normalize(proposal) } }),
    create: async (proposal) => ({
      ok: true,
      value: {
        version: 1,
        id: "pending-bundle-test",
        projectKey: "project",
        summary: proposal.summary,
        ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
        operations: normalize(proposal),
        status: "pending",
        source: "dream",
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
      } satisfies ProposalBundle,
    }),
    withdraw: async () => {
      throw new Error("unexpected withdraw in dream-durable seed");
    },
  };
}

function openDurableDreamRuntime(
  options: Omit<Parameters<typeof openDurableDreamRuntimeRaw>[0], "dreamTools"> & {
    dreamTools?: Parameters<typeof openDurableDreamRuntimeRaw>[0]["dreamTools"];
  },
): ReturnType<typeof openDurableDreamRuntimeRaw> {
  const provided = options.dreamTools;
  const state: DreamToolState = { ...(provided?.state ?? {}) };
  if (state.proposals === undefined) state.proposals = defaultProposalService();
  return openDurableDreamRuntimeRaw({
    ...options,
    dreamTools: { state, createExtension: provided?.createExtension ?? createDreamToolExtension },
  });
}

function conversationOrderLoader(log: string[]): (specifier: string) => Promise<unknown> {
  return async (specifier: string) => {
    if (specifier === "@earendil-works/pi-durable") {
      const durable = await import("@earendil-works/pi-durable");
      return {
        ...durable,
        Harness: {
          open: async (...args: Parameters<typeof durable.Harness.open>) => {
            const harness = await durable.Harness.open(...args);
            const originalConversation = harness.conversation.bind(harness);
            harness.conversation = async (
              ...conversationArgs: Parameters<typeof harness.conversation>
            ) => {
              const conversation = await originalConversation(...conversationArgs);
              if (conversation === undefined) return undefined;
              return new Proxy(conversation, {
                get(target, property) {
                  const value = Reflect.get(target, property, target);
                  if (typeof value !== "function") return value;
                  const name = String(property);
                  if (["abort", "configure", "reset", "submit", "waitForIdle"].includes(name)) {
                    return (...callArgs: unknown[]) => {
                      log.push(name);
                      return Reflect.apply(value, target, callArgs);
                    };
                  }
                  return value.bind(target);
                },
              });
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
type TestRuntimeDoc = JsonObject & {
  projects: Record<string, number>;
  checkpoints: Record<string, never>;
  journal: Record<string, never>;
};

function runtimeDocToken(durable: typeof import("@earendil-works/pi-durable")) {
  return durable.defineDoc<TestRuntimeDoc>({
    kind: "pi-dual-mem.dream-runtime",
    version: 1,
    scope: "session",
    initial: () => ({ projects: {}, checkpoints: {}, journal: {} }),
    checkpointWhen: () => false,
  });
}

async function readPersistedAgentState(
  directory: string,
  models: unknown,
): Promise<Record<string, unknown> | undefined> {
  const durable = await import("@earendil-works/pi-durable");
  const jsonl = await import("@earendil-works/pi-durable/storage/jsonl/node");
  const chord = await import("@earendil-works/chord/context");
  const context = chord.BACKGROUND_CONTEXT;
  const storage = await jsonl.openNodeJsonlStorage(directory, context);
  try {
    const harness = await durable.Harness.open(
      storage,
      { models: models as never, registry: durable.createRegistry() },
      context,
    );
    const doc = (await harness.snapshot(runtimeDocToken(durable), context)) as
      | TestRuntimeDoc
      | undefined;
    const conversationId = doc?.projects.project;
    if (typeof conversationId !== "number") return undefined;
    return (await harness.snapshot(durable.AgentDoc, conversationId as never, context)) as
      | Record<string, unknown>
      | undefined;
  } finally {
    await storage.close(context);
  }
}

async function seedDisabledConversation(directory: string, models: unknown): Promise<void> {
  const durable = await import("@earendil-works/pi-durable");
  const jsonl = await import("@earendil-works/pi-durable/storage/jsonl/node");
  const chord = await import("@earendil-works/chord/context");
  const context = chord.BACKGROUND_CONTEXT;
  const storage = await jsonl.openNodeJsonlStorage(directory, context);
  try {
    const harness = await durable.Harness.open(
      storage,
      { models: models as never, registry: durable.createRegistry() },
      context,
    );
    const conversation = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: {
          model: { provider: "fake", modelId: "m" },
          thinkingLevel: "off",
          extensions: [],
          tools: [],
          modelTools: [],
          instructions: "",
          compaction: { enabled: false },
          maxTurns: 1,
        },
      },
      context,
    );
    const token = runtimeDocToken(durable);
    await harness.commit(async (tx: Tx) => {
      const current = await tx.doc(token);
      current.projects.project = Number(conversation.id);
    }, context);
  } finally {
    await storage.close(context);
  }
}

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
    expect(firstResult).toMatchObject({ report: "hi", proposals: [], proposalBundles: [] });
    expect(firstResult.cost?.modelCalls).toBeGreaterThan(0);
    expect(firstResult.cost?.promptChars).toBeGreaterThan(0);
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

  it("runs light mode in its own conversation with light instructions, tools and checkpoint", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const options = {
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      dreamTools: { state: {}, createExtension: createDreamToolExtension },
    };
    const full = await openDurableDreamRuntime(options);
    const light = await openDurableDreamRuntime({ ...options, mode: "light" });
    try {
      await full.executor.run(input);
      await light.executor.run({ ...input, mode: "light" });
      await full.checkpointStore.save("project", checkpoint);
      await light.checkpointStore.save("project", { ...checkpoint, rounds: 9 });
      expect((await full.checkpointStore.load("project")).rounds).toBe(2);
      expect((await light.checkpointStore.load("project")).rounds).toBe(9);
    } finally {
      await light.close();
      await full.close();
    }
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.options.sessionId).toBeTruthy();
    expect(fake.calls[1]?.options.sessionId).toBeTruthy();
    expect(fake.calls[1]?.options.sessionId).not.toBe(fake.calls[0]?.options.sessionId);
    const fullContext = JSON.stringify(fake.calls[0]?.context);
    const lightContext = JSON.stringify(fake.calls[1]?.context);
    expect(fullContext).toContain("dream_propose_delete");
    expect(lightContext).not.toContain("dream_propose_delete");
    expect(lightContext).toContain("light session-end mode");
    expect(lightContext).toContain("Mode: light");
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
  it("retries invalid model output and maps exhaustion to a validation-stage error", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => "not json");
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      retryDelaysMs: [1, 1],
    });
    try {
      const error = await runtime.executor.run(input).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DreamExecutorError);
      expect((error as DreamExecutorError).stage).toBe("validation");
      expect((error as DreamExecutorError).message).toContain("after 3 attempts");
      expect(fake.calls).toHaveLength(3);
    } finally {
      await runtime.close();
    }
  });

  it("recovers when an invalid model response is followed by valid JSON", async () => {
    const directory = await tempDir();
    const fake = fakeModels((index) =>
      index < 2 ? 'All evidence gathered.\n{"report":"not parsed"}' : validReply,
    );
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      retryDelaysMs: [1, 1],
    });
    try {
      expect((await runtime.executor.run(input)).report).toBe("hi");
      expect(fake.calls).toHaveLength(3);
    } finally {
      await runtime.close();
    }
  });

  it("accepts report-only legacy JSON with empty proposals", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => '{"report":"Report only."}');
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      const result = await runtime.executor.run(input);
      expect(result.report).toBe("Report only.");
      expect(result.proposals).toEqual([]);
      expect(fake.calls).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it("retries provider failures and succeeds on the third attempt", async () => {
    const directory = await tempDir();
    const fake = fakeModels((index) => (index < 2 ? new Error("temporary outage") : validReply));
    const seen: DreamProgress[] = [];
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      retryDelaysMs: [1, 1],
      onProgress: (value) => seen.push(value),
    });
    try {
      expect((await runtime.executor.run(input)).report).toBe("hi");
      expect(fake.calls).toHaveLength(3);
      const running = seen.filter((progress) => progress.outcome === "running");
      expect(running.map((progress) => [progress.attempt, progress.attempts])).toEqual([
        [undefined, undefined],
        [2, 3],
        [3, 3],
      ]);
      expect(seen.at(-1)?.outcome).toBe("completed");
      expect(seen.some((progress) => progress.outcome === "failed")).toBe(false);
      expect(fake.calls[0]?.options.sessionId).toBeTruthy();
      for (const call of fake.calls) {
        expect(call.options.sessionId).toBe(fake.calls[0]?.options.sessionId);
      }
      const resets = (await readJsonlEntries(directory)).filter(
        (entry) => entry.kind === "pi.reset",
      );
      expect(resets).toHaveLength(2);
      const lastUserMessages =
        fake.calls[2]?.context.messages?.filter((message) => message.role === "user") ?? [];
      expect(lastUserMessages).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it("exhausts provider retries after three attempts with a single final failure", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => new Error("temporary outage"));
    const seen: DreamProgress[] = [];
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      retryDelaysMs: [1, 1],
      onProgress: (value) => seen.push(value),
    });
    try {
      const error = await runtime.executor.run(input).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DreamExecutorError);
      expect((error as DreamExecutorError).stage).toBe("provider");
      expect((error as DreamExecutorError).message).toContain("temporary outage");
      expect((error as DreamExecutorError).message).toContain("after 3 attempts");
      expect(fake.calls).toHaveLength(3);
      const failures = seen.filter((progress) => progress.outcome === "failed");
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({ outcome: "failed", attempt: 3, attempts: 3 });
      expect(failures[0]?.error).toContain("temporary outage");
    } finally {
      await runtime.close();
    }
  });

  it("aborts a retry backoff delay when the signal is cancelled", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => new Error("provider down"));
    const seen: DreamProgress[] = [];
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
      retryDelaysMs: [10_000],
      onProgress: (value) => seen.push(value),
    });
    try {
      const controller = new AbortController();
      const pending = runtime.executor
        .run(input, undefined, controller.signal)
        .catch((caught: unknown) => caught);
      const deadline = Date.now() + 5_000;
      while (fake.calls.length === 0) {
        if (Date.now() >= deadline) throw new Error("timed out waiting for provider call");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      const abortedAt = Date.now();
      controller.abort();
      const error = await pending;
      expect(Date.now() - abortedAt).toBeLessThan(1_000);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).name).toBe("AbortError");
      expect((error as Error).message).toBe("Dream cancelled.");
      expect(fake.calls).toHaveLength(1);
      expect(seen.at(-1)?.outcome).toBe("skipped");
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
    // Eight concurrent progress records coalesce into two document commits plus one checkpoint save.
    expect(probe.calls).toBe(3);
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
        const legacyReport = legacyFinishReport(reply);
        if (legacyReport !== undefined) {
          return assistantToolCall(requested, {
            id: `call-finish-${step}`,
            name: DREAM_PROPOSAL_TOOL_NAMES.finishDream,
            args: { report: legacyReport },
          });
        }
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
    await runtime.journalStore.save("project", sampleJournal);
    try {
      const result = await runtime.executor.run(input);
      expect(result.report).toBe("final");
      expect(calls.length).toBeGreaterThanOrEqual(2);
      const firstMessages = calls[0]?.context.messages ?? [];
      expect(firstMessages.map((message) => message.role)).toEqual(["system", "user", "user"]);
      const toolSystem = JSON.stringify(firstMessages[0]);
      expect(toolSystem).toContain("dream_finish_dream({ report })");
      expect(toolSystem).not.toContain("Return ONLY one JSON object");
      expect(String(firstMessages[1]?.content)).toContain("Dream journal handoff");
      const toolResult = (calls[1]?.context.messages ?? []).find(
        (message) => message.role === "toolResult",
      );
      expect(JSON.stringify(toolResult)).toContain("projectKey: project");
      expect(seenPrompts[0]).toContain("dream_project_context");
      expect(seenPrompts[0]).toContain("Dream journal handoff");
    } finally {
      await runtime.close();
    }
  });

  it("fails closed for a journal store without an open runtime", async () => {
    const store = new DurableDreamJournalStore();
    await expect(store.load("project")).rejects.toThrow(DREAM_DURABLE_UNAVAILABLE_MESSAGE);
    await expect(store.save("project", sampleJournal)).rejects.toThrow(
      DREAM_DURABLE_UNAVAILABLE_MESSAGE,
    );
  });

  it("delivers a bounded journal handoff only on a new conversation and keeps transcript entries", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      await runtime.journalStore.save("project", sampleJournal);
      expect(await runtime.journalStore.load("project")).toEqual(sampleJournal);
      expect((await runtime.executor.run(input)).report).toBe("hi");
      expect((await runtime.executor.run(input)).report).toBe("hi");
      expect(await runtime.journalStore.load("project")).toEqual(sampleJournal);
    } finally {
      await runtime.close();
    }
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls).toHaveLength(2);
    const firstMessages = fake.calls[0]?.context.messages ?? [];
    expect(firstMessages.map((message) => message.role)).toEqual(["system", "user", "user"]);
    const systemText = JSON.stringify(firstMessages[0]);
    expect(systemText).toContain("Memory dream agent instructions");
    expect(systemText).toContain("dream_finish_dream({ report })");
    const handoff = firstMessages[1]?.content;
    expect(typeof handoff).toBe("string");
    if (typeof handoff === "string") {
      expect(handoff.length).toBeLessThanOrEqual(DREAM_HANDOFF_MAX_CHARS);
      expect(handoff).toContain("historical reference only");
      expect(handoff).toContain("current <run-header> and dream tool results");
      expect(handoff).toContain("authoritative");
      expect(handoff).toContain("outcome=failed");
      expect(handoff).toContain("previous failure detail");
      expect(handoff).toContain("previous report excerpt");
      expect(handoff).toContain("Checkpoint: rounds=2");
      expect(handoff).toContain("lastScanned=1");
      expect(handoff).not.toContain("Provisional candidates");
      expect(handoff).not.toContain("Memory libraries");
    }
    const prompt = firstMessages[2]?.content;
    expect(typeof prompt).toBe("string");
    if (typeof prompt === "string") {
      expect(prompt).toContain("<run-header>");
      expect(prompt).toContain("project");
      expect(prompt).not.toBe(handoff);
    }
    const secondMessages = fake.calls[1]?.context.messages ?? [];
    expect(secondMessages.length).toBeGreaterThan(firstMessages.length);
    expect(secondMessages.slice(0, firstMessages.length)).toEqual(firstMessages);
    expect(secondMessages.at(-1)?.role).toBe("user");
    expect(
      secondMessages.filter((message) => JSON.stringify(message).includes("Dream journal handoff")),
    ).toHaveLength(1);
    expect(fake.calls[0]?.options.sessionId).toBeTruthy();
    expect(fake.calls[1]?.options.sessionId).toBe(fake.calls[0]?.options.sessionId);
    const entries = await readJsonlEntries(directory);
    const resetEntries = entries.filter((entry) => entry.kind === "pi.reset");
    expect(resetEntries).toHaveLength(1);
    const content = resetEntries[0]?.model?.[0]?.content;
    expect(typeof content).toBe("string");
    if (typeof content === "string") expect(content).toContain("Dream journal handoff");
    expect(entries.some((entry) => entry.kind === "pi.assistant")).toBe(true);
    expect(entries.some((entry) => entry.kind === "pi.compaction")).toBe(false);
  });

  it("appends subsequent rounds in the same conversation without a journal", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      expect(await runtime.journalStore.load("project")).toBeUndefined();
      expect((await runtime.executor.run(input)).report).toBe("hi");
      expect(await runtime.journalStore.load("project")).toBeUndefined();
      expect((await runtime.executor.run(input)).report).toBe("hi");
    } finally {
      await runtime.close();
    }
    expect(fake.calls).toHaveLength(2);
    const firstMessages = fake.calls[0]?.context.messages ?? [];
    const secondMessages = fake.calls[1]?.context.messages ?? [];
    expect(firstMessages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(secondMessages.length).toBeGreaterThan(firstMessages.length);
    expect(secondMessages.slice(0, firstMessages.length)).toEqual(firstMessages);
    expect(secondMessages.at(-1)?.role).toBe("user");
    expect(secondMessages.filter((message) => message.role === "user")).toHaveLength(2);
    expect(JSON.stringify(secondMessages)).not.toContain("Dream journal handoff");
    expect(fake.calls[1]?.options.sessionId).toBe(fake.calls[0]?.options.sessionId);
    const entries = await readJsonlEntries(directory);
    const resetEntries = entries.filter((entry) => entry.kind === "pi.reset");
    expect(resetEntries).toHaveLength(0);
    expect(entries.some((entry) => entry.kind === "pi.compaction")).toBe(false);
  });

  it("manual reset clears the dream conversation and starts the next run clean without handoff", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      expect(await runtime.resetConversation()).toBe(false);
      await runtime.journalStore.save("project", sampleJournal);
      expect((await runtime.executor.run(input)).report).toBe("hi");
      expect(await runtime.resetConversation()).toBe(true);
      expect(await runtime.journalStore.load("project")).toEqual(sampleJournal);
      expect((await runtime.executor.run(input)).report).toBe("hi");
    } finally {
      await runtime.close();
    }
    expect(fake.calls).toHaveLength(2);
    const firstMessages = fake.calls[0]?.context.messages ?? [];
    const secondMessages = fake.calls[1]?.context.messages ?? [];
    expect(firstMessages.map((message) => message.role)).toEqual(["system", "user", "user"]);
    expect(secondMessages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(JSON.stringify(secondMessages)).not.toContain("Dream journal handoff");
    expect(fake.calls[1]?.options.sessionId).toBe(fake.calls[0]?.options.sessionId);
  });

  it("persists automatic compaction enabled on the dream conversation", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      expect((await runtime.executor.run(input)).report).toBe("hi");
    } finally {
      await runtime.close();
    }
    const agent = await readPersistedAgentState(directory, fake.models);
    expect(agent?.compaction).toEqual({ enabled: true });
    const durable = await import("@earendil-works/pi-durable");
    expect(durable.DEFAULT_COMPACTION_POLICY).toMatchObject({
      enabled: true,
      reserveTokens: 16_384,
      keepRecentTokens: 20_000,
      backgroundTokens: 32_768,
    });
  });

  it("overrides an existing dream conversation created with compaction disabled", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    await seedDisabledConversation(directory, fake.models);
    const before = await readPersistedAgentState(directory, fake.models);
    expect(before?.compaction).toEqual({ enabled: false });
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: fake.models as never,
    });
    try {
      expect((await runtime.executor.run(input)).report).toBe("hi");
    } finally {
      await runtime.close();
    }
    const after = await readPersistedAgentState(directory, fake.models);
    expect(after?.compaction).toEqual({ enabled: true });
  });

  it("trims or omits the handoff for a small context window while prompt alone still errors", async () => {
    const promptLength = buildDreamInstructions().length + buildDreamPrompt(input).length;
    const omittedDir = await tempDir();
    const omittedFake = fakeModels(() => validReply);
    const omittedRuntime = await openDurableDreamRuntime({
      directory: omittedDir,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: omittedFake.models as never,
      contextWindow: promptLength + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS,
    });
    try {
      await omittedRuntime.journalStore.save("project", sampleJournal);
      expect((await omittedRuntime.executor.run(input)).report).toBe("hi");
    } finally {
      await omittedRuntime.close();
    }
    expect(omittedFake.calls).toHaveLength(1);
    const omittedMessages = omittedFake.calls[0]?.context.messages ?? [];
    expect(omittedMessages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(JSON.stringify(omittedMessages)).not.toContain("Dream journal handoff");

    const trimmedDir = await tempDir();
    const trimmedFake = fakeModels(() => validReply);
    const trimmedRuntime = await openDurableDreamRuntime({
      directory: trimmedDir,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: trimmedFake.models as never,
      contextWindow: promptLength + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS + 400,
    });
    try {
      await trimmedRuntime.journalStore.save("project", sampleJournal);
      expect((await trimmedRuntime.executor.run(input)).report).toBe("hi");
    } finally {
      await trimmedRuntime.close();
    }
    expect(trimmedFake.calls).toHaveLength(1);
    const trimmedMessages = trimmedFake.calls[0]?.context.messages ?? [];
    expect(trimmedMessages.map((message) => message.role)).toEqual(["system", "user", "user"]);
    const trimmedHandoff = trimmedMessages[1]?.content;
    expect(typeof trimmedHandoff).toBe("string");
    if (typeof trimmedHandoff === "string") {
      expect(trimmedHandoff.length).toBeLessThanOrEqual(400);
      expect(trimmedHandoff).toContain("Last run:");
    }

    const tightDir = await tempDir();
    const tightFake = fakeModels(() => validReply);
    const tightRuntime = await openDurableDreamRuntime({
      directory: tightDir,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: tightFake.models as never,
      contextWindow: promptLength + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS - 1,
    });
    try {
      await tightRuntime.journalStore.save("project", sampleJournal);
      const error = await tightRuntime.executor.run(input).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DreamExecutorError);
      expect((error as DreamExecutorError).stage).toBe("context");
      expect(tightFake.calls).toHaveLength(0);
    } finally {
      await tightRuntime.close();
    }
  });

  it("counts tool-mode instructions in the context budget", async () => {
    const promptLength = buildDreamInstructions().length + buildDreamPrompt(input).length;
    const tightDir = await tempDir();
    const tightFake = fakeModels(() => validReply);
    const tightRuntime = await openDurableDreamRuntime({
      directory: tightDir,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: tightFake.models as never,
      dreamTools: { state: {}, createExtension: createDreamToolExtension },
      contextWindow: promptLength + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS - 1,
    });
    try {
      const error = await tightRuntime.executor.run(input).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DreamExecutorError);
      expect((error as DreamExecutorError).stage).toBe("context");
      expect(tightFake.calls).toHaveLength(0);
    } finally {
      await tightRuntime.close();
    }

    const okDir = await tempDir();
    const okFake = fakeModels(() => validReply);
    const okRuntime = await openDurableDreamRuntime({
      directory: okDir,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: okFake.models as never,
      dreamTools: { state: {}, createExtension: createDreamToolExtension },
      contextWindow: promptLength + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS,
    });
    try {
      expect((await okRuntime.executor.run(input)).report).toBe("hi");
    } finally {
      await okRuntime.close();
    }
    expect(okFake.calls).toHaveLength(1);
  });

  it("counts a round request in the context fit and handoff budget", async () => {
    const request = "focus on auth docs";
    const requestInput: DreamRunInput = { ...input, request };
    const basePromptLength = buildDreamInstructions().length + buildDreamPrompt(input).length;
    const requestPromptLength =
      buildDreamInstructions().length + buildDreamPrompt(requestInput).length;
    expect(requestPromptLength).toBeGreaterThan(basePromptLength);

    const tightDir = await tempDir();
    const tightFake = fakeModels(() => validReply);
    const tightRuntime = await openDurableDreamRuntime({
      directory: tightDir,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: tightFake.models as never,
      contextWindow: basePromptLength + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS,
    });
    try {
      const error = await tightRuntime.executor
        .run(requestInput)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DreamExecutorError);
      expect((error as DreamExecutorError).stage).toBe("context");
      expect(tightFake.calls).toHaveLength(0);
    } finally {
      await tightRuntime.close();
    }

    const lastRun = sampleJournal.lastRun;
    if (lastRun === undefined) throw new Error("sample journal requires lastRun");
    const journalWithRequest: DreamJournalEntry = {
      ...sampleJournal,
      lastRun: { ...lastRun, request: "prior focus" },
    };
    const okDir = await tempDir();
    const okFake = fakeModels(() => validReply);
    const okRuntime = await openDurableDreamRuntime({
      directory: okDir,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: okFake.models as never,
      contextWindow: requestPromptLength + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS + 400,
    });
    try {
      await okRuntime.journalStore.save("project", journalWithRequest);
      expect((await okRuntime.executor.run(requestInput)).report).toBe("hi");
    } finally {
      await okRuntime.close();
    }
    const messages = okFake.calls[0]?.context.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["system", "user", "user"]);
    const handoff = messages[1]?.content;
    expect(typeof handoff).toBe("string");
    if (typeof handoff === "string") {
      expect(handoff.length).toBeLessThanOrEqual(400);
      expect(handoff).toContain("Last run request: prior focus");
    }
    expect(String(messages[2]?.content)).toContain("<round-request>");
    expect(String(messages[2]?.content)).toContain(request);
  });
  it("reopen with model switch preserves conversation history without handoff and accumulates usage per model", async () => {
    const directory = await tempDir();
    const fake = fakeModels(() => validReply);
    const openOptions = {
      directory,
      projectKey: "project",
      models: fake.models as never,
    };
    const first = await openDurableDreamRuntime({
      ...openOptions,
      model: { provider: "fake", id: "m" },
    });
    try {
      expect((await first.executor.run(input)).report).toBe("hi");
      await first.journalStore.save("project", {
        ...sampleJournal,
        lastRun: {
          at: "2026-12-20T02:00:00.000Z",
          outcome: "completed",
          model: "fake/m",
          rounds: 3,
          scanned: 5,
          queued: 1,
        },
        lastSuccess: {
          at: "2026-12-20T02:00:00.000Z",
          rounds: 3,
          reportExcerpt: "reopened excerpt",
          scanned: 5,
          queued: 1,
        },
      });
    } finally {
      await first.close();
    }
    const second = await openDurableDreamRuntime({
      ...openOptions,
      model: { provider: "fake", id: "m2", thinking: "high" },
    });
    try {
      expect((await second.executor.run(input)).report).toBe("hi");
    } finally {
      await second.close();
    }
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls).toHaveLength(2);
    const firstMessages = fake.calls[0]?.context.messages ?? [];
    expect(firstMessages.map((message) => message.role)).toEqual(["system", "user"]);
    const secondMessages = fake.calls[1]?.context.messages ?? [];
    expect(secondMessages.length).toBeGreaterThan(firstMessages.length);
    expect(secondMessages.slice(0, firstMessages.length)).toEqual(firstMessages);
    expect(secondMessages.at(-1)?.role).toBe("user");
    expect(JSON.stringify(secondMessages)).not.toContain("Dream journal handoff");
    expect(fake.calls[0]?.model.id).toBe("m");
    expect(fake.calls[1]?.model.id).toBe("m2");
    expect(fake.calls[1]?.options.reasoning).toBe("high");
    expect(fake.calls[0]?.options.sessionId).toBeTruthy();
    expect(fake.calls[1]?.options.sessionId).toBe(fake.calls[0]?.options.sessionId);
    const usage = await readUsageModels(directory);
    expect(usage).toBeDefined();
    if (usage === undefined) return;
    expect(usage).toHaveProperty("fake/m");
    expect(usage).toHaveProperty("fake/m2");
    expect((usage["fake/m"] as { input?: number }).input).toBeGreaterThan(0);
    expect((usage["fake/m2"] as { input?: number }).input).toBeGreaterThan(0);
    const entries = await readJsonlEntries(directory);
    const resets = entries.filter((entry) => entry.kind === "pi.reset");
    expect(resets).toHaveLength(0);
    expect(entries.some((entry) => entry.kind === "pi.compaction")).toBe(false);
    expect(entries.some((entry) => entry.kind === "pi.assistant")).toBe(true);
  });

  it("aborts an unfinished prior submission on reopen before configure and waitForIdle with no stale model call", async () => {
    const directory = await tempDir();
    const baseFake = fakeModels(() => validReply);
    let staleStarted = false;
    const hangingModels = {
      ...(baseFake.models as Record<string, unknown>),
      streamSimple: (
        _requested: unknown,
        _context: unknown,
        options?: { signal?: AbortSignal },
      ) => {
        staleStarted = true;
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
    const first = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: hangingModels as never,
    });
    const controller = new AbortController();
    const pendingFirst = first.executor
      .run({ ...input, total: 111, request: "stale-111" }, undefined, controller.signal)
      .catch((caught: unknown) => caught);
    const deadline = Date.now() + 5_000;
    while (!staleStarted) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for stale stream");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const snapshotDirectory = join(await tempDir(), "snapshot");
    await cp(directory, snapshotDirectory, { recursive: true });
    const snapshotEntries = await readJsonlEntries(snapshotDirectory);
    expect(snapshotEntries.some((entry) => entry.kind === "pi.user")).toBe(true);
    expect(snapshotEntries.some((entry) => entry.kind === "pi.assistant")).toBe(false);
    expect(JSON.stringify(snapshotEntries)).toContain("stale-111");
    controller.abort();
    await pendingFirst;
    await first.close();

    const order: string[] = [];
    const secondFake = fakeModels(() => validReply);
    const second = await openDurableDreamRuntime({
      directory: snapshotDirectory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: secondFake.models as never,
      loader: conversationOrderLoader(order),
    });
    try {
      expect(
        (await second.executor.run({ ...input, total: 222, request: "fresh-222" })).report,
      ).toBe("hi");
    } finally {
      await second.close();
    }
    expect(secondFake.calls).toHaveLength(1);
    const prompt = secondFake.calls[0]?.context.messages?.at(-1)?.content;
    expect(typeof prompt).toBe("string");
    if (typeof prompt === "string") {
      expect(prompt).toContain("fresh-222");
      expect(prompt).not.toContain("stale-111");
    }
    expect(order.slice(0, 4)).toEqual(["abort", "configure", "waitForIdle", "submit"]);
  });

  it("runs multiple tool rounds, stages a proposal and finishes with dream_finish_dream", async () => {
    expect(DREAM_MAX_TOOL_TURNS).toBeGreaterThanOrEqual(32);
    const directory = await tempDir();
    const calls: Array<{ context: { messages?: Array<{ role: string; content: unknown }> } }> = [];
    const created: BundleProposalInput[] = [];
    const normalize = (proposal: BundleProposalInput): BundleOperation[] =>
      proposal.operations.map(
        (operation) => ({ ...operation, baseline: "test-baseline" }) as BundleOperation,
      );
    const service: DreamProposalService = {
      validate: async (proposal) => ({
        ok: true,
        value: { operations: normalize(proposal) },
      }),
      create: async (proposal) => {
        created.push(proposal);
        const bundle: ProposalBundle = {
          version: 1,
          id: "pending-bundle-1",
          projectKey: "project",
          summary: proposal.summary,
          ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
          operations: normalize(proposal),
          status: "pending",
          source: "dream",
          createdAt: "2026-12-17T00:00:00.000Z",
          updatedAt: "2026-12-17T00:00:00.000Z",
        };
        return { ok: true, value: bundle };
      },
      withdraw: async () => {
        throw new Error("unexpected withdraw in dream tool steps");
      },
    };
    const steps = [
      { name: "dream_project_context", args: {} },
      {
        name: DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert,
        args: {
          scope: "global",
          category: "convention",
          name: "pnpm",
          description: "use pnpm",
          content: "Always use pnpm for installs.",
          reason: "captured preference",
          bundle: "prefs",
          summary: "Runtime preferences",
        },
      },
      {
        name: DREAM_PROPOSAL_TOOL_NAMES.finishDream,
        args: {
          report: "Finished with one pending bundle.",
          workModeComplaints: ["The finish tool lacks a schema hint."],
        },
      },
    ];
    const base = fakeModels(() => validReply);
    const models = {
      ...(base.models as Record<string, unknown>),
      streamSimple: (
        requested: { provider: string; id: string },
        context: { messages?: Array<{ role: string; content: unknown }> },
      ) => {
        calls.push({ context });
        const step = calls.length - 1;
        const next = steps[step];
        if (next === undefined) return assistantText(requested, "Done.");
        return assistantToolCall(requested, {
          id: `call-${step + 1}`,
          name: next.name,
          args: next.args,
        });
      },
    };
    const toolState: DreamToolState = { proposals: service };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
      dreamTools: { state: toolState, createExtension: createDreamToolExtension },
    });
    try {
      const result = await runtime.executor.run(input);
      expect(result.report).toBe("Finished with one pending bundle.");
      expect(result.proposals).toEqual([]);
      expect(result.proposalBundles).toHaveLength(1);
      expect(result.proposalBundles?.[0]?.id).toBe("pending-bundle-1");
      expect(result.workModeComplaints).toEqual(["The finish tool lacks a schema hint."]);
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({
        summary: "Runtime preferences",
        reason: "captured preference",
        operations: [expect.objectContaining({ action: "upsert", name: "pnpm" })],
      });
      expect(calls.length).toBeGreaterThanOrEqual(3);
      const toolResults = (calls.at(-1)?.context.messages ?? [])
        .filter((message) => message.role === "toolResult")
        .map((message) => JSON.stringify(message))
        .join("\n");
      expect(toolResults).toContain("Preflight validation passed");
    } finally {
      await runtime.close();
    }
  });

  it("rejects legacy JSON when staged proposal bundles were never finished", async () => {
    const directory = await tempDir();
    const service: DreamProposalService = {
      validate: async (proposal) => ({
        ok: true,
        value: {
          operations: proposal.operations.map(
            (operation) => ({ ...operation, baseline: "test-baseline" }) as BundleOperation,
          ),
        },
      }),
      create: async () => {
        throw new Error("create should not be called for legacy JSON output");
      },
      withdraw: async () => {
        throw new Error("withdraw should not be called for legacy JSON output");
      },
    };
    const base = fakeModels(() => validReply);
    const models = {
      ...(base.models as Record<string, unknown>),
      streamSimple: (
        requested: { provider: string; id: string },
        context: { messages?: Array<{ role: string; content: unknown }> },
      ) => {
        if ((context.messages ?? []).at(-1)?.role === "user") {
          return assistantToolCall(requested, {
            id: "call-staged-1",
            name: DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert,
            args: {
              scope: "global",
              category: "convention",
              name: "pnpm",
              description: "use pnpm",
              content: "Always use pnpm for installs.",
              summary: "Runtime preferences",
            },
          });
        }
        return assistantText(requested, '{"report":"legacy finish","candidates":[]}');
      },
    };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
      dreamTools: {
        state: { proposals: service },
        createExtension: createDreamToolExtension,
      },
      retryDelaysMs: [1, 1],
    });
    try {
      let caught: unknown;
      try {
        await runtime.executor.run(input);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DreamExecutorError);
      const executorError = caught as DreamExecutorError;
      expect(executorError.stage).toBe("validation");
      expect(executorError.message).toContain("legacy JSON");
      expect(executorError.message).toContain("proposal-1");
      expect(executorError.message).toContain("dream_finish_dream");
    } finally {
      await runtime.close();
    }
  });

  it("cuts off a tool loop at maxToolTurns with an actionable turn_limit error and no retry", async () => {
    const directory = await tempDir();
    const calls: Array<{ context: { messages?: Array<{ role: string; content: unknown }> } }> = [];
    const base = fakeModels(() => validReply);
    const models = {
      ...(base.models as Record<string, unknown>),
      streamSimple: (
        requested: { provider: string; id: string },
        context: { messages?: Array<{ role: string; content: unknown }> },
      ) => {
        calls.push({ context });
        return assistantToolCall(requested, {
          id: `call-${calls.length}`,
          name: "dream_project_context",
          args: {},
        });
      },
    };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
      dreamTools: { state: {}, createExtension: createDreamToolExtension },
      maxToolTurns: 2,
      retryDelaysMs: [1, 1],
    });
    try {
      let caught: unknown;
      try {
        await runtime.executor.run(input);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DreamExecutorError);
      const executorError = caught as DreamExecutorError;
      expect(executorError.stage).toBe("provider");
      expect(executorError.message).toContain("dream model returned no answer: turn_limit");
      expect(executorError.message).toContain("2 turns");
      expect(executorError.message).not.toContain("after 3 attempts");
      expect(calls).toHaveLength(2);
    } finally {
      await runtime.close();
    }
  });

  it("applies the light 16-turn cap to the durable agent config", async () => {
    const directory = await tempDir();
    let calls = 0;
    const base = fakeModels(() => validReply);
    const models = {
      ...(base.models as Record<string, unknown>),
      streamSimple: (
        requested: { provider: string; id: string },
        _context: { messages?: Array<{ role: string; content: unknown }> },
      ) => {
        calls += 1;
        return assistantToolCall(requested, {
          id: `call-light-${calls}`,
          name: "dream_project_context",
          args: {},
        });
      },
    };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      mode: "light",
      model: { provider: "fake", id: "m" },
      models: models as never,
      dreamTools: { state: {}, createExtension: createDreamToolExtension },
      retryDelaysMs: [1, 1],
    });
    try {
      let caught: unknown;
      try {
        await runtime.executor.run({ ...input, mode: "light" });
      } catch (error) {
        caught = error;
      }
      expect(DREAM_LIGHT_MAX_TOOL_TURNS).toBe(16);
      expect(caught).toBeInstanceOf(DreamExecutorError);
      const error = caught as DreamExecutorError;
      expect(error.message).toContain("dream model returned no answer: turn_limit");
      expect(error.message).toContain("16 turns");
      expect(calls).toBe(16);
    } finally {
      await runtime.close();
    }
  });

  it("passes a tool error result back to the model and accepts the final answer", async () => {
    const directory = await tempDir();
    const calls: Array<{ context: { messages?: Array<{ role: string; content: unknown }> } }> = [];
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
          return assistantToolCall(requested, {
            id: "call-error-1",
            name: "dream_read_memory",
            args: { location: "global", name: "missing" },
          });
        }
        return assistantToolCall(requested, {
          id: "call-finish-1",
          name: DREAM_PROPOSAL_TOOL_NAMES.finishDream,
          args: { report: "recovered from tool error" },
        });
      },
    };
    const runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
      dreamTools: { state: {}, createExtension: createDreamToolExtension },
    });
    try {
      const result = await runtime.executor.run(input);
      expect(result.report).toBe("recovered from tool error");
      expect(calls.length).toBeGreaterThanOrEqual(2);
      const toolResults = (calls[1]?.context.messages ?? [])
        .filter((message) => message.role === "toolResult")
        .map((message) => JSON.stringify(message))
        .join("\n");
      expect(toolResults).toContain("not an accessible library");
    } finally {
      await runtime.close();
    }
  });

  it("steers a live run with whenBusy steer and reports placed true", async () => {
    const directory = await tempDir();
    const submitted: Array<Record<string, unknown>> = [];
    const base = fakeModels(() => validReply);
    let runtime: Awaited<ReturnType<typeof openDurableDreamRuntime>> | undefined;
    let modelCalls = 0;
    const models = {
      ...(base.models as Record<string, unknown>),
      streamSimple: (
        requested: { provider: string; id: string },
        _context: { messages?: Array<{ role: string; content: unknown }> },
      ) => {
        const step = modelCalls;
        modelCalls += 1;
        if (step === 0) {
          const steerPromise =
            runtime === undefined ? Promise.resolve() : runtime.steer("focus the docs");
          const message = {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "call-steer-1",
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
              await steerPromise;
              yield { type: "start", partial: message };
              yield { type: "done", reason: "toolUse", message };
            },
            async result() {
              await steerPromise;
              return message;
            },
          };
        }
        return assistantToolCall(requested, {
          id: "call-finish-steer",
          name: DREAM_PROPOSAL_TOOL_NAMES.finishDream,
          args: { report: "steered" },
        });
      },
    };
    const loader = async (specifier: string): Promise<unknown> => {
      if (specifier === "@earendil-works/pi-durable") {
        const durable = await import("@earendil-works/pi-durable");
        return {
          ...durable,
          Harness: {
            open: async (...args: Parameters<typeof durable.Harness.open>) => {
              const harness = await durable.Harness.open(...args);
              const wrap = <T extends object>(conversation: T): T =>
                new Proxy(conversation, {
                  get(target, property) {
                    const value = Reflect.get(target, property, target);
                    if (typeof value !== "function") return value;
                    if (String(property) === "submit") {
                      return (draft: Record<string, unknown>, ...rest: unknown[]) => {
                        submitted.push(draft);
                        return Reflect.apply(value, target, [draft, ...rest]);
                      };
                    }
                    return value.bind(target);
                  },
                });
              const originalConversation = harness.conversation.bind(harness);
              harness.conversation = async (
                ...conversationArgs: Parameters<typeof harness.conversation>
              ) => {
                const conversation = await originalConversation(...conversationArgs);
                return conversation === undefined ? undefined : wrap(conversation);
              };
              const originalCreate = harness.createConversation.bind(harness);
              harness.createConversation = async (
                ...conversationArgs: Parameters<typeof harness.createConversation>
              ) => wrap(await originalCreate(...conversationArgs));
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
    runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
      dreamTools: { state: {}, createExtension: createDreamToolExtension },
      loader,
    });
    try {
      const result = await runtime.executor.run(input);
      expect(result.report).toBe("steered");
      expect(result.steers).toEqual([{ text: "focus the docs", placed: true }]);
      const steerDraft = submitted.find((draft) => draft.whenBusy === "steer");
      expect(steerDraft).toEqual({
        type: "input",
        content: buildDreamRoundRequestBlock("focus the docs"),
        whenBusy: "steer",
        whenIdle: "reject",
      });
      await expect(runtime.steer("too late")).rejects.toMatchObject({ name: "ConversationIdle" });
    } finally {
      await runtime.close();
    }
  });

  it("reports an unplaced steer as placed false and withdraws it", async () => {
    const directory = await tempDir();
    const base = fakeModels(() => validReply);
    let runtime: Awaited<ReturnType<typeof openDurableDreamRuntime>> | undefined;
    let steered = false;
    const models = {
      ...(base.models as Record<string, unknown>),
      streamSimple: (
        requested: { provider: string; id: string },
        _context: { messages?: Array<{ role: string; content: unknown }> },
      ) => {
        const steerPromise =
          !steered && runtime !== undefined ? runtime.steer("late note") : Promise.resolve();
        steered = true;
        const message = {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-finish-late",
              name: DREAM_PROPOSAL_TOOL_NAMES.finishDream,
              arguments: { report: "hi" },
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
            await steerPromise;
            yield { type: "start", partial: message };
            yield { type: "done", reason: "toolUse", message };
          },
          async result() {
            await steerPromise;
            return message;
          },
        };
      },
    };
    runtime = await openDurableDreamRuntime({
      directory,
      projectKey: "project",
      model: { provider: "fake", id: "m" },
      models: models as never,
    });
    try {
      const result = await runtime.executor.run(input);
      expect(result.report).toBe("hi");
      expect(result.steers).toEqual([{ text: "late note", placed: false }]);
    } finally {
      await runtime.close();
    }
  });
});
