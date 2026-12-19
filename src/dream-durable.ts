/**
 * Optional @earendil-works/pi-durable backed dream runtime.
 *
 * The package is loaded dynamically so pi-dual-mem keeps working without it:
 * when the package is missing or initialization fails, the host falls back to
 * the in-process LocalDreamExecutor and local checkpoint store with a warning.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type {
  AgentChange,
  Conversation,
  ConversationId,
  EntryRecord,
  Harness,
  HarnessOptions,
} from "@earendil-works/pi-durable";
import type { DreamModelConfig } from "./config.js";
import {
  assertDreamPromptFitsContext,
  buildDreamPrompt,
  type DreamCheckpoint,
  type DreamCheckpointStore,
  type DreamExecutor,
  DreamExecutorError,
  type DreamExecutorResult,
  type DreamExecutorStage,
  type DreamProgress,
  type DreamProgressRecord,
  type DreamRunInput,
  normalizeCheckpoint,
  throwIfDreamAborted,
  validateDreamResult,
} from "./dream.js";

const DURABLE_MODULE = "@earendil-works/pi-durable";
const JSONL_MODULE = "@earendil-works/pi-durable/storage/jsonl/node";
const CHORD_CONTEXT_MODULE = "@earendil-works/chord/context";
const DREAM_DURABLE_TIMEOUT_MS = 180_000;

function abortError(): Error {
  const error = new Error("Dream cancelled.");
  error.name = "AbortError";
  return error;
}

export const DREAM_DURABLE_UNAVAILABLE_MESSAGE =
  "Durable dream runtime is not open; call openDurableDreamRuntime() or configure dream.durable with @earendil-works/pi-durable installed";

export type DurableModuleLoader = (specifier: string) => Promise<unknown>;

type DurableModule = typeof import("@earendil-works/pi-durable");
type JsonlModule = typeof import("@earendil-works/pi-durable/storage/jsonl/node");
type ChordContextModule = typeof import("@earendil-works/chord/context");
type DurableModels = NonNullable<HarnessOptions["models"]>;

export class DurableDreamUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DurableDreamUnavailableError";
  }
}

export interface DurableDreamRuntimeOptions {
  readonly directory: string;
  readonly projectKey: string;
  readonly model: DreamModelConfig;
  readonly models: DurableModels;
  readonly cacheRetention?: "short" | "long" | "none";
  readonly contextWindow?: number;
  readonly descriptionLimit?: number;
  readonly bodyLimit?: number;
  readonly loader?: DurableModuleLoader;
  /**
   * Receives dream progress so it can be recorded in the runtime document:
   * the read-only dream-view panel reads it without opening the store for write.
   */
  readonly onProgress?: (progress: DreamProgress) => void;
}

export interface DurableDreamRuntime {
  readonly executor: DreamExecutor;
  readonly checkpointStore: DreamCheckpointStore;
  readonly progressRecord?: DreamProgressRecord;
  close(): Promise<void>;
}

type DreamRuntimeDoc = {
  projects: Record<string, number>;
  checkpoints: Record<string, string>;
  /** Last dream progress written by this run, read by the dream-view panel. */
  progress?: Record<string, string | number>;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultLoader(specifier: string): Promise<unknown> {
  return import(specifier);
}

async function loadModule<T>(loader: DurableModuleLoader, specifier: string): Promise<T> {
  try {
    return (await loader(specifier)) as T;
  } catch (error) {
    throw new DurableDreamUnavailableError(
      `Optional dependency ${specifier} is unavailable: ${errorText(error)}`,
    );
  }
}

function readCheckpoint(raw: string | undefined, projectKey: string): DreamCheckpoint {
  if (raw === undefined) return normalizeCheckpoint(undefined, projectKey);
  try {
    return normalizeCheckpoint(JSON.parse(raw), projectKey);
  } catch {
    return normalizeCheckpoint(undefined, projectKey);
  }
}

function answerText(entry: EntryRecord | undefined): string {
  if (entry?.model === undefined) return "";
  const texts: string[] = [];
  for (const message of entry.model) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === "text") texts.push(part.text);
    }
  }
  return texts.join("\n").trim();
}

/**
 * Adapt the host ModelRegistry to the pi-durable Models surface used by the
 * harness. Registry streaming performs provider auth resolution itself, so
 * getAuth stays undefined; Harness only binds the method at construction.
 */
export function createDurableDreamModels(
  registry: ExtensionContext["modelRegistry"],
): DurableModels {
  const models = {
    getProviders: () => [],
    getProvider: () => undefined,
    getModels: (provider?: string) =>
      provider === undefined
        ? registry.getAll()
        : registry.getAll().filter((model) => model.provider === provider),
    getModel: (provider: string, id: string) => registry.find(provider, id),
    getModelsOfType: (type: never, provider?: string) => registry.getModelsOfType(type, provider),
    getModelOfType: (type: never, provider: string, id: string) =>
      registry.getModelOfType(type, provider, id),
    getAllModels: (provider?: string) =>
      provider === undefined
        ? registry.getAll()
        : registry.getAll().filter((model) => model.provider === provider),
    refresh: () => registry.refresh(),
    checkAuth: async () => undefined,
    getAvailable: async (provider?: string) =>
      provider === undefined
        ? registry.getAvailable()
        : registry.getAvailable().filter((model) => model.provider === provider),
    getAvailableOfType: async (type: never, provider?: string) =>
      registry.getModelsOfType(type, provider),
    getAllAvailable: async () => registry.getAll(),
    getAuth: async () => undefined,
    login: async () => {
      throw new Error("pi-dual-mem does not support logging in through pi-durable");
    },
    logout: async () => undefined,
    stream: (
      model: Parameters<typeof registry.stream>[0],
      context: Parameters<typeof registry.stream>[1],
      options: Parameters<typeof registry.stream>[2],
    ) => registry.stream(model, context, options),
    complete: (
      model: Parameters<typeof registry.complete>[0],
      context: Parameters<typeof registry.complete>[1],
      options: Parameters<typeof registry.complete>[2],
    ) => registry.complete(model, context, options),
    streamSimple: (
      model: Parameters<typeof registry.streamSimple>[0],
      context: Parameters<typeof registry.streamSimple>[1],
      options: Parameters<typeof registry.streamSimple>[2],
    ) => registry.streamSimple(model, context, options),
    completeSimple: (
      model: Parameters<typeof registry.streamSimple>[0],
      context: Parameters<typeof registry.streamSimple>[1],
      options: Parameters<typeof registry.streamSimple>[2],
    ) => registry.streamSimple(model, context, options).result(),
    streamDeferred: () => {
      throw new Error("pi-dual-mem does not use deferred model fetches");
    },
    fetchDeferred: async () => {
      throw new Error("pi-dual-mem does not use deferred model fetches");
    },
    cancelDeferred: async () => undefined,
    generateImages: async () => {
      throw new Error("pi-dual-mem does not generate images");
    },
    classify: async () => {
      throw new Error("pi-dual-mem does not classify through pi-durable");
    },
  };
  return models as unknown as DurableModels;
}

export async function openDurableDreamRuntime(
  options: DurableDreamRuntimeOptions,
): Promise<DurableDreamRuntime> {
  const loader = options.loader ?? defaultLoader;
  const durable = await loadModule<DurableModule>(loader, DURABLE_MODULE);
  const jsonl = await loadModule<JsonlModule>(loader, JSONL_MODULE);
  const chord = await loadModule<ChordContextModule>(loader, CHORD_CONTEXT_MODULE);
  const context = chord.BACKGROUND_CONTEXT;
  let storage: Awaited<ReturnType<JsonlModule["openNodeJsonlStorage"]>> | undefined;
  try {
    storage = await jsonl.openNodeJsonlStorage(options.directory, context);
    const harness: Harness = await durable.Harness.open(
      storage,
      {
        models: options.models,
        registry: durable.createRegistry(),
        settings: {
          stream: {
            cacheRetention: options.cacheRetention ?? "short",
            timeoutMs: DREAM_DURABLE_TIMEOUT_MS,
          },
          compaction: { enabled: false },
        },
      },
      context,
    );
    harness.resume();

    const docToken = durable.defineDoc<DreamRuntimeDoc>({
      kind: "pi-dual-mem.dream-runtime",
      version: 1,
      scope: "session",
      initial: () => ({ projects: {}, checkpoints: {} }),
      checkpointWhen: () => false,
    });

    const readDoc = async (): Promise<DreamRuntimeDoc> => {
      const snapshot = await harness.snapshot(docToken, context);
      return {
        projects: { ...(snapshot?.projects ?? {}) },
        checkpoints: { ...(snapshot?.checkpoints ?? {}) },
        ...(snapshot?.progress === undefined ? {} : { progress: { ...snapshot.progress } }),
      };
    };

    const agentConfig: AgentChange = {
      model: { provider: options.model.provider, modelId: options.model.id },
      thinkingLevel: options.model.thinking ?? "off",
      extensions: [],
      tools: [],
      modelTools: [],
      instructions: null,
      compaction: { enabled: false },
      maxTurns: 1,
    };

    const prepareConversation = async (): Promise<Conversation> => {
      const document = await readDoc();
      const existingId = document.projects[options.projectKey];
      let conversation: Conversation | undefined;
      if (typeof existingId === "number") {
        conversation = await harness.conversation(existingId as ConversationId, context);
      }
      if (conversation === undefined) {
        conversation = await harness.createConversation(
          {
            ownership: { kind: "ownerless" },
            agent: agentConfig,
          },
          context,
        );
        const conversationId = conversation.id;
        await harness.commit(async (tx) => {
          const current = await tx.doc(docToken);
          current.projects[options.projectKey] = Number(conversationId);
        }, context);
        return conversation;
      }
      await conversation.waitForIdle(context);
      await conversation.configure(agentConfig, context);
      await conversation.reset(undefined, context);
      await conversation.waitForIdle(context);
      return conversation;
    };

    const runExecution = async (
      input: DreamRunInput,
      onStage?: (stage: DreamExecutorStage) => void,
      signal?: AbortSignal,
    ): Promise<DreamExecutorResult> => {
      throwIfDreamAborted(signal);
      if (input.projectKey !== options.projectKey) {
        throw new DreamExecutorError(
          "provider",
          `Durable dream runtime opened for project ${options.projectKey}, got ${input.projectKey}`,
        );
      }
      const prompt = buildDreamPrompt(input);
      assertDreamPromptFitsContext(prompt, options.contextWindow ?? input.contextWindow);
      let raw: string;
      onStage?.("provider");
      const waitForAnswer = async (conversation: Conversation) => {
        throwIfDreamAborted(signal);
        const submission = await conversation.submit({ type: "input", content: prompt }, context);
        if (signal?.aborted) {
          await conversation.abort(context).catch(() => undefined);
          throwIfDreamAborted(signal);
        }
        if (signal === undefined) return submission.wait(context);
        let onAbort: (() => void) | undefined;
        const aborted = new Promise<never>((_resolve, reject) => {
          onAbort = () => {
            void conversation
              .abort(context)
              .catch(() => undefined)
              .finally(() => reject(abortError()));
          };
          signal.addEventListener("abort", onAbort, { once: true });
        });
        try {
          return await Promise.race([submission.wait(context), aborted]);
        } catch (error) {
          if (signal.aborted) throw abortError();
          throw error;
        } finally {
          if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
        }
      };
      try {
        const conversation = await prepareConversation();
        throwIfDreamAborted(signal);
        const settled = await waitForAnswer(conversation);
        throwIfDreamAborted(signal);
        if (settled.status !== "done") {
          const detail = settled.detail === undefined ? "" : ` (${JSON.stringify(settled.detail)})`;
          throw new DreamExecutorError(
            "provider",
            `dream model returned no answer: ${settled.reason}${detail}`,
          );
        }
        const page = await conversation.entries(
          { maxEntryId: settled.answer, order: "descending" },
          1,
          undefined,
          context,
        );
        raw = answerText(page.items[0]);
        if (raw === "") {
          throw new DreamExecutorError("provider", "dream model returned an empty response");
        }
      } catch (error) {
        if (signal?.aborted) throw abortError();
        if (error instanceof Error && error.name === "AbortError") throw error;
        if (error instanceof DreamExecutorError) throw error;
        throw new DreamExecutorError("provider", errorText(error));
      }
      throwIfDreamAborted(signal);
      onStage?.("validation");
      return validateDreamResult(raw, input, {
        ...(options.descriptionLimit === undefined
          ? {}
          : { descriptionLimit: options.descriptionLimit }),
        ...(options.bodyLimit === undefined ? {} : { bodyLimit: options.bodyLimit }),
      });
    };

    const checkpointStore: DreamCheckpointStore = {
      load: async (projectKey: string): Promise<DreamCheckpoint> => {
        const document = await readDoc();
        return readCheckpoint(document.checkpoints[projectKey], projectKey);
      },
      save: async (projectKey: string, checkpoint: DreamCheckpoint): Promise<void> => {
        await harness.commit(async (tx) => {
          const document = await tx.doc(docToken);
          document.checkpoints[projectKey] = JSON.stringify(checkpoint);
        }, context);
      },
    };

    // Mirror dream progress into the runtime document so /dual-mem dream-view
    // can show it read-only. Progress is advisory: a write failure is ignored.
    const recordProgress = async (progress: DreamProgress): Promise<void> => {
      options.onProgress?.(progress);
      const fields: Record<string, string | number> = { updatedAt: new Date().toISOString() };
      for (const [key, value] of Object.entries(progress)) {
        if (typeof value === "string" || typeof value === "number") fields[key] = value;
      }
      try {
        await harness.commit(async (tx) => {
          const document = await tx.doc(docToken);
          document.progress = fields;
        }, context);
      } catch {
        // The dream outcome itself is unaffected; the panel keeps the last value.
      }
    };
    const runWithProgress: DreamExecutor["run"] = async (input, onStage, signal) => {
      try {
        await recordProgress({ outcome: "running", stage: "asking-model" });
        const result = await runExecution(input, onStage, signal);
        await recordProgress({ outcome: "completed" });
        return result;
      } catch (error) {
        const aborted =
          signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
        await recordProgress({
          outcome: aborted ? "skipped" : "failed",
          ...(error instanceof Error ? { error: error.message } : {}),
        });
        throw error;
      }
    };

    return {
      executor: { run: runWithProgress },
      progressRecord: { record: recordProgress },
      checkpointStore,
      close: async () => {
        await harness.close(context);
      },
    };
  } catch (error) {
    await storage?.close(context).catch(() => undefined);
    if (error instanceof DurableDreamUnavailableError) throw error;
    throw new DurableDreamUnavailableError(
      `pi-durable dream runtime could not be initialized: ${errorText(error)}`,
    );
  }
}

/** pi-durable backed dream executor; fails closed when no runtime was opened. */
export class DurableDreamExecutor implements DreamExecutor {
  readonly runtime?: DurableDreamRuntime;

  constructor(runtime?: DurableDreamRuntime) {
    this.runtime = runtime;
  }

  async run(
    input: DreamRunInput,
    onStage?: (stage: DreamExecutorStage) => void,
    signal?: AbortSignal,
  ): Promise<DreamExecutorResult> {
    if (this.runtime === undefined) {
      throw new DreamExecutorError("provider", DREAM_DURABLE_UNAVAILABLE_MESSAGE);
    }
    throwIfDreamAborted(signal);
    return this.runtime.executor.run(input, onStage, signal);
  }
}

/** pi-durable document backed checkpoint store; fails closed without a runtime. */
export class DurableDreamCheckpointStore implements DreamCheckpointStore {
  readonly runtime?: DurableDreamRuntime;

  constructor(runtime?: DurableDreamRuntime) {
    this.runtime = runtime;
  }

  async load(projectKey: string): Promise<DreamCheckpoint> {
    if (this.runtime === undefined) {
      throw new Error(DREAM_DURABLE_UNAVAILABLE_MESSAGE);
    }
    return this.runtime.checkpointStore.load(projectKey);
  }

  async save(projectKey: string, checkpoint: DreamCheckpoint): Promise<void> {
    if (this.runtime === undefined) {
      throw new Error(DREAM_DURABLE_UNAVAILABLE_MESSAGE);
    }
    await this.runtime.checkpointStore.save(projectKey, checkpoint);
  }
}

export interface DurableDreamFallbackOptions {
  readonly open: () => Promise<DurableDreamRuntime>;
  readonly fallbackExecutor: DreamExecutor;
  readonly fallbackCheckpointStore: DreamCheckpointStore;
  readonly onFallback?: (message: string) => void;
}

export interface DreamRuntimeSeams {
  readonly executor: DreamExecutor;
  readonly checkpointStore: DreamCheckpointStore;
  readonly progressRecord?: DreamProgressRecord;
  close(): Promise<void>;
}

/**
 * Open the durable runtime lazily on first use (after runDream acquires its
 * lock), and fall back once to the in-process seams when open fails.
 */
export function createDurableDreamSeams(options: DurableDreamFallbackOptions): DreamRuntimeSeams {
  let runtimePromise: Promise<DurableDreamRuntime | undefined> | undefined;

  const getRuntime = (): Promise<DurableDreamRuntime | undefined> => {
    if (runtimePromise === undefined) {
      runtimePromise = options.open().catch((error: unknown) => {
        options.onFallback?.(errorText(error));
        return undefined;
      });
    }
    return runtimePromise;
  };

  return {
    executor: {
      run: async (
        input: DreamRunInput,
        onStage?: (stage: DreamExecutorStage) => void,
        signal?: AbortSignal,
      ): Promise<DreamExecutorResult> => {
        const runtime = await getRuntime();
        return runtime === undefined
          ? options.fallbackExecutor.run(input, onStage, signal)
          : runtime.executor.run(input, onStage, signal);
      },
    },
    progressRecord: {
      record: async (progress: DreamProgress): Promise<void> => {
        const runtime = await getRuntime();
        await runtime?.progressRecord?.record(progress);
      },
    },
    checkpointStore: {
      load: async (projectKey: string): Promise<DreamCheckpoint> => {
        const runtime = await getRuntime();
        return runtime === undefined
          ? options.fallbackCheckpointStore.load(projectKey)
          : runtime.checkpointStore.load(projectKey);
      },
      save: async (projectKey: string, checkpoint: DreamCheckpoint): Promise<void> => {
        const runtime = await getRuntime();
        if (runtime === undefined) {
          await options.fallbackCheckpointStore.save(projectKey, checkpoint);
          return;
        }
        await runtime.checkpointStore.save(projectKey, checkpoint);
      },
    },
    close: async () => {
      const runtime = await runtimePromise;
      if (runtime !== undefined) await runtime.close();
    },
  };
}
