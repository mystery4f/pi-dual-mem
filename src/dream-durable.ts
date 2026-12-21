/**
 * @earendil-works/pi-durable backed dream runtime.
 *
 * The package is loaded dynamically so the plugin can report an actionable
 * error when it is missing, but there is no in-process fallback: opening the
 * runtime must succeed or the dream run fails closed.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type {
  AgentChange,
  Conversation,
  ConversationId,
  EntryRecord,
  Harness,
  HarnessOptions,
  Submission,
  Tx,
} from "@earendil-works/pi-durable";
import type { DreamModelConfig } from "./config.js";
import {
  assertDreamPromptFitsContext,
  buildDreamHandoff,
  buildDreamInstructions,
  buildDreamPrompt,
  buildDreamRoundRequestBlock,
  DREAM_PROPOSAL_TOOL_NAMES,
  type DreamCheckpoint,
  type DreamCheckpointStore,
  type DreamExecutor,
  DreamExecutorError,
  type DreamExecutorResult,
  type DreamExecutorStage,
  type DreamJournalEntry,
  type DreamJournalStore,
  type DreamProgress,
  type DreamProgressRecord,
  type DreamRunInput,
  type DreamSteerOutcome,
  dreamHandoffBudget,
  normalizeCheckpoint,
  normalizeDreamJournal,
  throwIfDreamAborted,
  validateDreamResult,
} from "./dream.js";
import type { createDreamToolExtension, DreamToolState } from "./dream-tools.js";
import {
  beginDreamToolRun,
  computeDreamToolResultBudget,
  getFinishedDreamResult,
  getStagedDreamProposalKeys,
} from "./dream-tools.js";

const DURABLE_MODULE = "@earendil-works/pi-durable";
const JSONL_MODULE = "@earendil-works/pi-durable/storage/jsonl/node";
const CHORD_CONTEXT_MODULE = "@earendil-works/chord/context";
const DREAM_DURABLE_TIMEOUT_MS = 180_000;
const DREAM_PROVIDER_RETRY_DELAYS_MS = [1_000, 3_000] as const;

function abortError(): Error {
  const error = new Error("Dream cancelled.");
  error.name = "AbortError";
  return error;
}

export const DREAM_DURABLE_UNAVAILABLE_MESSAGE =
  "Durable dream runtime is not open; call openDurableDreamRuntime() before running a dream (local fallback was removed)";

export type DurableModuleLoader = (specifier: string) => Promise<unknown>;

type DurableModule = typeof import("@earendil-works/pi-durable");
type JsonlModule = typeof import("@earendil-works/pi-durable/storage/jsonl/node");
type ChordContextModule = typeof import("@earendil-works/chord/context");
type DurableModels = NonNullable<HarnessOptions["models"]>;

/**
 * How many model/tool rounds one durable dream run may take before the tool
 * loop is cut off. 32 covers investigation plus proposal staging on capable
 * models while tool results stay bounded by computeDreamToolResultBudget.
 */
export const DREAM_MAX_TOOL_TURNS = 32;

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
  /** Installs the read-only dream tools and their per-run state; omitted, the dream runs prompt-only. */
  readonly dreamTools?: {
    readonly state: DreamToolState;
    readonly createExtension: typeof createDreamToolExtension;
  };
  /** Model/tool rounds one run may take; defaults to DREAM_MAX_TOOL_TURNS. */
  readonly maxToolTurns?: number;
  /**
   * Receives dream progress so it can be recorded in the runtime document:
   * the read-only dream-view panel reads it without opening the store for write.
   */
  readonly onProgress?: (progress: DreamProgress) => void;
  /** Internal retry delays for tests; production uses 1s then 3s. */
  readonly retryDelaysMs?: readonly number[];
}

export interface DurableDreamRuntime {
  readonly executor: DreamExecutor;
  readonly checkpointStore: DreamCheckpointStore;
  readonly journalStore: DreamJournalStore;
  readonly progressRecord?: DreamProgressRecord;
  /** Append operator input to the live run; throws ConversationIdle when idle. */
  steer(text: string): Promise<void>;
  close(): Promise<void>;
}

type DreamRuntimeDoc = {
  projects: Record<string, number>;
  checkpoints: Record<string, string>;
  journal?: Record<string, string>;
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
      `Optional dependency ${specifier} is unavailable: ${errorText(error)}. Install @earendil-works/pi-durable to enable dreaming.`,
    );
  }
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfDreamAborted(signal);
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (timer !== undefined) clearTimeout(timer);
      reject(abortError());
    };
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) {
      clearTimeout(timer);
      reject(abortError());
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isRetryableDreamFailure(error: unknown): boolean {
  return (
    error instanceof DreamExecutorError &&
    (error.stage === "provider" || error.stage === "validation")
  );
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
  const dreamRegistry = durable.createRegistry();
  const dreamTools =
    options.dreamTools === undefined
      ? undefined
      : options.dreamTools.createExtension(options.dreamTools.state);
  const instructions = buildDreamInstructions({ tools: options.dreamTools !== undefined });
  if (dreamTools !== undefined) dreamRegistry.install(dreamTools.extension);
  let storage: Awaited<ReturnType<JsonlModule["openNodeJsonlStorage"]>> | undefined;
  try {
    storage = await jsonl.openNodeJsonlStorage(options.directory, context);
    const harness: Harness = await durable.Harness.open(
      storage,
      {
        models: options.models,
        registry: dreamRegistry,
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

    let commitTail: Promise<void> = Promise.resolve();
    const enqueueCommit = <T>(change: (tx: Tx) => T | Promise<T>): Promise<T> => {
      const result = commitTail.then(() => harness.commit(change, context));
      commitTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };

    const docToken = durable.defineDoc<DreamRuntimeDoc>({
      kind: "pi-dual-mem.dream-runtime",
      version: 1,
      scope: "session",
      initial: () => ({ projects: {}, checkpoints: {}, journal: {} }),
      checkpointWhen: () => false,
    });

    const readDoc = async (): Promise<DreamRuntimeDoc> => {
      const snapshot = await harness.snapshot(docToken, context);
      return {
        projects: { ...(snapshot?.projects ?? {}) },
        checkpoints: { ...(snapshot?.checkpoints ?? {}) },
        ...(snapshot?.journal === undefined ? {} : { journal: { ...snapshot.journal } }),
        ...(snapshot?.progress === undefined ? {} : { progress: { ...snapshot.progress } }),
      };
    };

    const agentConfig: AgentChange = {
      model: { provider: options.model.provider, modelId: options.model.id },
      thinkingLevel: options.model.thinking ?? "off",
      extensions: dreamTools === undefined ? [] : [dreamTools.extension],
      tools: dreamTools === undefined ? [] : [...dreamTools.tools],
      modelTools: dreamTools === undefined ? [] : [...dreamTools.tools],
      instructions,
      compaction: { enabled: false },
      maxTurns: dreamTools === undefined ? 1 : (options.maxToolTurns ?? DREAM_MAX_TOOL_TURNS),
    };

    const prepareConversation = async (handoff: string | undefined): Promise<Conversation> => {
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
        await enqueueCommit(async (tx) => {
          const current = await tx.doc(docToken);
          current.projects[options.projectKey] = Number(conversationId);
        });
        if (handoff !== undefined) {
          await conversation.configure(agentConfig, context);
          await conversation.reset(handoff, context);
          await conversation.waitForIdle(context);
        }
        return conversation;
      }
      // On reopen, pi-durable resume() can replay an unfinished run from before a crash.
      // Abort first so the stale run is cancelled and the conversation goes idle before reset.
      await conversation.abort(context);
      await conversation.configure(agentConfig, context);
      await conversation.reset(handoff, context);
      await conversation.waitForIdle(context);
      return conversation;
    };

    let liveSteer: ((text: string) => Promise<void>) | undefined;
    const runExecution = async (
      input: DreamRunInput,
      onStage?: (stage: DreamExecutorStage) => void,
      signal?: AbortSignal,
    ): Promise<DreamExecutorResult> => {
      throwIfDreamAborted(signal);
      if (input.projectKey !== options.projectKey) {
        throw new DreamExecutorError(
          "validation",
          `Durable dream runtime opened for project ${options.projectKey}, got ${input.projectKey}`,
        );
      }
      const prompt = buildDreamPrompt(input, { tools: options.dreamTools !== undefined });
      const contextWindow = options.contextWindow ?? input.contextWindow;
      const promptChars = instructions.length + prompt.length;
      assertDreamPromptFitsContext(prompt, contextWindow, instructions.length);
      const journal = await journalStore.load(options.projectKey).catch(() => undefined);
      const handoff = buildDreamHandoff(journal, {
        checkpoint: input.checkpoint,
        maxChars: dreamHandoffBudget(promptChars, contextWindow),
      });
      if (options.dreamTools !== undefined) {
        beginDreamToolRun(
          options.dreamTools.state,
          input,
          computeDreamToolResultBudget(contextWindow, promptChars),
        );
      }
      let raw = "";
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
      const admittedSteers: { readonly text: string; readonly submission: Submission }[] = [];
      let steerChain: Promise<void> = Promise.resolve();
      const settleSteers = async (
        conversation: Conversation,
        admitted: readonly { readonly text: string; readonly submission: Submission }[],
        answerId: EntryRecord["id"] | undefined,
      ): Promise<readonly DreamSteerOutcome[]> => {
        if (admitted.length === 0) return [];
        const outcomes: DreamSteerOutcome[] = [];
        let abortConversation = false;
        for (const steer of admitted) {
          const record = await steer.submission.status(context).catch(() => undefined);
          const entry = record !== undefined && "entry" in record ? record.entry : undefined;
          const placed =
            answerId !== undefined &&
            entry !== undefined &&
            (record?.status === "placed" || record?.status === "done") &&
            Number(entry) < Number(answerId);
          if (!placed) {
            if (record?.status === "queued") {
              await steer.submission.abort(context).catch(() => undefined);
            } else if (entry !== undefined) {
              abortConversation = true;
            }
          }
          outcomes.push({ text: steer.text, placed });
        }
        if (abortConversation) {
          await conversation.abort(context).catch(() => undefined);
          await conversation.waitForIdle(context).catch(() => undefined);
        }
        return outcomes;
      };
      let steers: readonly DreamSteerOutcome[] = [];
      try {
        const conversation = await prepareConversation(handoff);
        throwIfDreamAborted(signal);
        liveSteer = (text: string): Promise<void> => {
          const task = steerChain.then(async () => {
            const submission = await conversation.submit(
              {
                type: "input",
                content: buildDreamRoundRequestBlock(text),
                whenBusy: "steer",
                whenIdle: "reject",
              },
              context,
            );
            admittedSteers.push({ text, submission });
          });
          steerChain = task.catch(() => undefined);
          return task;
        };
        const settled = await waitForAnswer(conversation);
        liveSteer = undefined;
        await steerChain;
        steers = await settleSteers(
          conversation,
          admittedSteers,
          settled.status === "done" ? settled.answer : undefined,
        );
        throwIfDreamAborted(signal);
        const finished = () =>
          options.dreamTools === undefined
            ? undefined
            : getFinishedDreamResult(options.dreamTools.state, input);
        if (settled.status !== "done") {
          if (finished() === undefined) {
            const detail =
              settled.detail === undefined ? "" : ` (${JSON.stringify(settled.detail)})`;
            throw new DreamExecutorError(
              "provider",
              `dream model returned no answer: ${settled.reason}${detail}`,
            );
          }
        } else {
          const page = await conversation.entries(
            { maxEntryId: settled.answer, order: "descending" },
            1,
            undefined,
            context,
          );
          raw = answerText(page.items[0]);
          if (raw === "" && finished() === undefined) {
            throw new DreamExecutorError("provider", "dream model returned an empty response");
          }
        }
      } catch (error) {
        liveSteer = undefined;
        if (signal?.aborted) throw abortError();
        if (error instanceof Error && error.name === "AbortError") throw error;
        if (error instanceof DreamExecutorError) throw error;
        throw new DreamExecutorError("provider", errorText(error));
      }
      throwIfDreamAborted(signal);
      onStage?.("validation");
      const finishedResult =
        options.dreamTools === undefined
          ? undefined
          : getFinishedDreamResult(options.dreamTools.state, input);
      if (finishedResult !== undefined) {
        return {
          report: finishedResult.report,
          proposals: [],
          proposalBundles: finishedResult.proposalBundles,
          ...(steers.length === 0 ? {} : { steers }),
        };
      }
      const stagedKeys =
        options.dreamTools === undefined
          ? []
          : getStagedDreamProposalKeys(options.dreamTools.state, input);
      if (stagedKeys.length > 0) {
        throw new DreamExecutorError(
          "validation",
          `dream model returned legacy JSON without calling ${DREAM_PROPOSAL_TOOL_NAMES.finishDream}; staged proposal bundle(s) ${stagedKeys.join(", ")} were not saved. Call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} to validate and persist staged proposals.`,
        );
      }
      const validated = validateDreamResult(raw, input, {
        ...(options.descriptionLimit === undefined
          ? {}
          : { descriptionLimit: options.descriptionLimit }),
        ...(options.bodyLimit === undefined ? {} : { bodyLimit: options.bodyLimit }),
      });
      return steers.length === 0 ? validated : { ...validated, steers };
    };

    const checkpointStore: DreamCheckpointStore = {
      load: async (projectKey: string): Promise<DreamCheckpoint> => {
        const document = await readDoc();
        return readCheckpoint(document.checkpoints[projectKey], projectKey);
      },
      save: async (projectKey: string, checkpoint: DreamCheckpoint): Promise<void> => {
        await enqueueCommit(async (tx) => {
          const document = await tx.doc(docToken);
          document.checkpoints[projectKey] = JSON.stringify(checkpoint);
        });
      },
    };

    const journalStore: DreamJournalStore = {
      load: async (projectKey: string): Promise<DreamJournalEntry | undefined> => {
        const document = await readDoc();
        const raw = document.journal?.[projectKey];
        if (raw === undefined) return undefined;
        try {
          return normalizeDreamJournal(JSON.parse(raw), projectKey);
        } catch {
          return undefined;
        }
      },
      save: async (projectKey: string, journal: DreamJournalEntry): Promise<void> => {
        await enqueueCommit(async (tx) => {
          const document = await tx.doc(docToken);
          document.journal = {
            ...(document.journal ?? {}),
            [projectKey]: JSON.stringify(journal),
          };
        });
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
        await enqueueCommit(async (tx) => {
          const document = await tx.doc(docToken);
          document.progress = fields;
        });
      } catch {
        // The dream outcome itself is unaffected; the panel keeps the last value.
      }
    };
    const runWithProgress: DreamExecutor["run"] = async (input, onStage, signal) => {
      const retryDelays = options.retryDelaysMs ?? DREAM_PROVIDER_RETRY_DELAYS_MS;
      const maxAttempts = retryDelays.length + 1;
      let attempt = 0;
      try {
        for (;;) {
          attempt += 1;
          throwIfDreamAborted(signal);
          await recordProgress({
            outcome: "running",
            stage: "asking-model",
            ...(attempt > 1 ? { attempt, attempts: maxAttempts } : {}),
          });
          try {
            const result = await runExecution(input, onStage, signal);
            await recordProgress({ outcome: "completed" });
            return result;
          } catch (error) {
            const aborted =
              signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
            if (aborted) throw error;
            if (!isRetryableDreamFailure(error)) throw error;
            const delayMs = retryDelays[attempt - 1];
            if (delayMs === undefined) {
              if (attempt > 1) {
                const message = error instanceof Error ? error.message : String(error);
                const stage = error instanceof DreamExecutorError ? error.stage : "provider";
                throw new DreamExecutorError(stage, `${message} (after ${attempt} attempts)`);
              }
              throw error;
            }
            await delayWithAbort(delayMs, signal);
          }
        }
      } catch (error) {
        const aborted =
          signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
        await recordProgress({
          outcome: aborted ? "skipped" : "failed",
          ...(attempt > 1 ? { attempt, attempts: maxAttempts } : {}),
          ...(error instanceof Error ? { error: error.message } : {}),
        });
        throw error;
      }
    };
    return {
      executor: { run: runWithProgress },
      progressRecord: { record: recordProgress },
      checkpointStore,
      journalStore,
      steer: async (text: string): Promise<void> => {
        if (liveSteer === undefined) {
          const error = new Error("Dream conversation is not running.");
          error.name = "ConversationIdle";
          throw error;
        }
        await liveSteer(text);
      },
      close: async () => {
        await commitTail;
        await harness.close(context);
      },
    };
  } catch (error) {
    await storage?.close(context).catch(() => undefined);
    if (error instanceof DurableDreamUnavailableError) throw error;
    throw new DurableDreamUnavailableError(
      `pi-durable dream runtime could not be initialized: ${errorText(error)}. Check that dream.model is valid and the dream data directory is writable.`,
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

/** pi-durable document backed journal store; fails closed without a runtime. */
export class DurableDreamJournalStore implements DreamJournalStore {
  readonly runtime?: DurableDreamRuntime;

  constructor(runtime?: DurableDreamRuntime) {
    this.runtime = runtime;
  }

  async load(projectKey: string): Promise<DreamJournalEntry | undefined> {
    if (this.runtime === undefined) {
      throw new Error(DREAM_DURABLE_UNAVAILABLE_MESSAGE);
    }
    return this.runtime.journalStore.load(projectKey);
  }

  async save(projectKey: string, journal: DreamJournalEntry): Promise<void> {
    if (this.runtime === undefined) {
      throw new Error(DREAM_DURABLE_UNAVAILABLE_MESSAGE);
    }
    await this.runtime.journalStore.save(projectKey, journal);
  }
}
