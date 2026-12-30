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
  Cursor,
  EntryId,
  Harness,
  HarnessOptions,
  Submission,
  Tx,
} from "@earendil-works/pi-durable";
import type { DreamModelConfig } from "./config.js";
import {
  beginDreamToolRun,
  type DreamToolState,
  getFinishedDreamResult,
  getStagedDreamProposalKeys,
} from "./dream/tool-state.js";
import {
  DREAM_RUN_TIMEOUT_MS,
  type DreamConversationPort,
  runDreamTurn,
} from "./dream-durable-execution.js";
import {
  type DreamCheckpoint,
  type DreamCheckpointStore,
  type DreamJournalEntry,
  type DreamJournalStore,
  normalizeCheckpoint,
  normalizeDreamJournal,
} from "./dream-journal.js";
import {
  DREAM_LIGHT_MAX_TOOL_TURNS,
  type DreamRunMode,
  dreamModeStorageKey,
} from "./dream-mode.js";
import { buildDreamInstructions, buildLightDreamInstructions } from "./dream-prompt.js";
import {
  type DreamExecutor,
  type DreamProgress,
  type DreamProgressRecord,
  throwIfDreamAborted,
} from "./dream-run.js";
import type { createDreamToolExtension } from "./dream-tools.js";
import {
  DreamExecutorError,
  type DreamExecutorResult,
  type DreamExecutorStage,
  type DreamRunInput,
} from "./dream-validation.js";
import { errorText } from "./errors.js";

const DURABLE_MODULE = "@earendil-works/pi-durable";
const JSONL_MODULE = "@earendil-works/pi-durable/storage/jsonl/node";
const CHORD_CONTEXT_MODULE = "@earendil-works/chord/context";
const DREAM_DURABLE_TIMEOUT_MS = 180_000;

export const DREAM_DURABLE_UNAVAILABLE_MESSAGE =
  "Durable dream runtime is not open; call openDurableDreamRuntime() before running a dream (local fallback was removed)";

export type DurableModuleLoader = (specifier: string) => Promise<unknown>;

type DurableModule = typeof import("@earendil-works/pi-durable");
type JsonlModule = typeof import("@earendil-works/pi-durable/storage/jsonl/node");
type ChordContextModule = typeof import("@earendil-works/chord/context");
type DurableModels = Extract<
  NonNullable<HarnessOptions["models"]>,
  { readonly getProviders: unknown }
>;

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
  /** Dream mode for this runtime; defaults to full. */
  readonly mode?: DreamRunMode;
  readonly loader?: DurableModuleLoader;
  /** Installs the read-only dream tools and their per-run state; every dream run uses tools. */
  readonly dreamTools: {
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
  /** Internal overall run timeout for tests; production uses DREAM_RUN_TIMEOUT_MS. */
  readonly runTimeoutMs?: number;
}

export interface DurableDreamRuntime {
  readonly executor: DreamExecutor;
  readonly checkpointStore: DreamCheckpointStore;
  readonly journalStore: DreamJournalStore;
  readonly progressRecord?: DreamProgressRecord;
  /** Append operator input to the live run; throws ConversationIdle when idle. */
  steer(text: string): Promise<void>;
  /** Start a clean conversation without a handoff; false when the project has none yet. */
  resetConversation(): Promise<boolean>;
  close(): Promise<void>;
}

type DreamRuntimeDoc = {
  projects: Record<string, number>;
  checkpoints: Record<string, string>;
  journal?: Record<string, string>;
  /** Last dream progress written by this run, read by the dream-view panel. */
  progress?: Record<string, string | number>;
};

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

function readCheckpoint(raw: string | undefined, projectKey: string): DreamCheckpoint {
  if (raw === undefined) return normalizeCheckpoint(undefined, projectKey);
  try {
    return normalizeCheckpoint(JSON.parse(raw), projectKey);
  } catch {
    return normalizeCheckpoint(undefined, projectKey);
  }
}

const RUNTIME_DOCUMENT_KIND = "pi-dual-mem.dream-runtime";
const DOCUMENT_PAGE_LIMIT = 200;

interface CheckpointDocRecord {
  readonly id?: unknown;
  readonly kind?: unknown;
}

interface CheckpointDocPage {
  readonly items?: readonly CheckpointDocRecord[];
  readonly next?: unknown;
}

interface ReadOnlyCheckpointStorage {
  scanDocuments(
    query: unknown,
    limit: number,
    cursor: unknown,
    context: unknown,
  ): Promise<CheckpointDocPage>;
  document(
    id: unknown,
    at: unknown,
    context: unknown,
  ): Promise<{ readonly value?: unknown } | undefined>;
  close(context: unknown): Promise<void>;
}

interface ReadOnlyJsonlModule {
  openNodeJsonlStorage(
    directory: string,
    context: unknown,
    options?: { readonly readOnly?: boolean },
  ): Promise<ReadOnlyCheckpointStorage>;
}

/**
 * Read one mode's checkpoint from the durable runtime document without opening
 * a harness: the JSONL store is opened read-only so a live writer is never
 * disturbed. Returns undefined when the store has no runtime document yet.
 */
export async function readDurableDreamCheckpoint(
  directory: string,
  projectKey: string,
  mode: DreamRunMode,
  loader: DurableModuleLoader = defaultLoader,
): Promise<DreamCheckpoint | undefined> {
  const jsonl = await loadModule<ReadOnlyJsonlModule>(loader, JSONL_MODULE);
  const chord = await loadModule<ChordContextModule>(loader, CHORD_CONTEXT_MODULE);
  const context = chord.BACKGROUND_CONTEXT;
  const storage = await jsonl.openNodeJsonlStorage(directory, context, { readOnly: true });
  try {
    const key = dreamModeStorageKey(projectKey, mode);
    let cursor: unknown;
    for (;;) {
      const page = await storage.scanDocuments(
        { scope: { kind: "session" }, at: "current" },
        DOCUMENT_PAGE_LIMIT,
        cursor,
        context,
      );
      for (const record of page.items ?? []) {
        if (record.kind !== RUNTIME_DOCUMENT_KIND || record.id === undefined) continue;
        const stored = await storage.document(record.id, "current", context);
        const value = stored?.value;
        if (typeof value !== "object" || value === null) continue;
        const checkpoints = (value as { checkpoints?: unknown }).checkpoints;
        if (typeof checkpoints !== "object" || checkpoints === null) continue;
        const raw = (checkpoints as Record<string, unknown>)[key];
        return typeof raw === "string" ? readCheckpoint(raw, projectKey) : undefined;
      }
      if (page.next === undefined || page.next === null) return undefined;
      cursor = page.next;
    }
  } finally {
    await storage.close(context).catch(() => undefined);
  }
}

/**
 * Adapt the host ModelRegistry to the pi-durable Models surface used by the
 * harness. Registry streaming performs provider auth resolution itself, so
 * getAuth stays undefined; Harness only binds the method at construction.
 */
/**
 * pi-coding-agent and pi-durable resolve separate pi-ai copies (1.9.1 under
 * pi-coding-agent, 1.10.0 under pi-durable). Their object shapes match at
 * runtime, but their branded transcript types are nominally incompatible, so
 * every forwarding edge crosses through this explicit boundary helper.
 */
const bridge = <T>(value: unknown): T => value as T;

export function createDurableDreamModels(
  registry: ExtensionContext["modelRegistry"],
): DurableModels {
  const allModels = new Map<string, ReturnType<typeof registry.getAll>>();
  const availableModels = new Map<string, ReturnType<typeof registry.getAvailable>>();
  const allFor = (provider?: string) => {
    const key = provider ?? "";
    let cached = allModels.get(key);
    if (cached === undefined) {
      const models = registry.getAll();
      cached =
        provider === undefined ? models : models.filter((model) => model.provider === provider);
      allModels.set(key, cached);
    }
    return cached;
  };
  const availableFor = (provider?: string) => {
    const key = provider ?? "";
    let cached = availableModels.get(key);
    if (cached === undefined) {
      const models = registry.getAvailable();
      cached =
        provider === undefined ? models : models.filter((model) => model.provider === provider);
      availableModels.set(key, cached);
    }
    return cached;
  };

  const models = {
    getProviders: () => {
      const providers = new Map<string, NonNullable<ReturnType<typeof registry.getProvider>>>();
      for (const model of registry.getAll()) {
        if (providers.has(model.provider)) continue;
        const provider = registry.getProvider(model.provider);
        if (provider !== undefined) providers.set(model.provider, provider);
      }
      return bridge<ReturnType<DurableModels["getProviders"]>>([...providers.values()]);
    },
    getProvider: (id: string) =>
      bridge<ReturnType<DurableModels["getProvider"]>>(registry.getProvider(id)),
    getModels: (provider?: string) =>
      bridge<ReturnType<DurableModels["getModels"]>>(
        allFor(provider).filter((model) => (model.type ?? "chat") === "chat"),
      ),
    getModel: (provider: string, id: string) =>
      bridge<ReturnType<DurableModels["getModel"]>>(registry.find(provider, id)),
    getModelsOfType: ((type: Parameters<typeof registry.getModelsOfType>[0], provider?: string) =>
      bridge<ReturnType<DurableModels["getModelsOfType"]>>(
        registry.getModelsOfType(type, provider),
      )) as DurableModels["getModelsOfType"],
    getModelOfType: ((
      type: Parameters<typeof registry.getModelOfType>[0],
      provider: string,
      id: string,
    ) =>
      bridge<ReturnType<DurableModels["getModelOfType"]>>(
        registry.findOfType(type, provider, id),
      )) as DurableModels["getModelOfType"],
    getAllModels: (provider?: string) =>
      bridge<ReturnType<DurableModels["getAllModels"]>>(allFor(provider)),
    refresh: async (...args: Parameters<DurableModels["refresh"]>) => {
      allModels.clear();
      availableModels.clear();
      return bridge<ReturnType<DurableModels["refresh"]>>(
        registry.refresh(bridge<Parameters<typeof registry.refresh>[0]>(args[0])),
      );
    },
    checkAuth: async () => undefined,
    getAvailable: async (provider?: string) =>
      bridge<Awaited<ReturnType<DurableModels["getAvailable"]>>>(availableFor(provider)),
    getAvailableOfType: (async (
      type: Parameters<typeof registry.getAvailableOfType>[0],
      provider?: string,
    ) =>
      bridge<Awaited<ReturnType<DurableModels["getAvailableOfType"]>>>(
        availableFor(provider).filter((model) => (model.type ?? "chat") === type),
      )) as DurableModels["getAvailableOfType"],
    getAllAvailable: async (provider?: string) =>
      bridge<Awaited<ReturnType<DurableModels["getAllAvailable"]>>>(availableFor(provider)),
    getAuth: async () => undefined,
    login: async () => {
      throw new Error("pi-dual-mem does not support logging in through pi-durable");
    },
    logout: async () => undefined,
    stream: ((...args: Parameters<typeof registry.stream>) =>
      bridge<ReturnType<DurableModels["stream"]>>(
        registry.stream(
          bridge<Parameters<typeof registry.stream>[0]>(args[0]),
          bridge<Parameters<typeof registry.stream>[1]>(args[1]),
          bridge<Parameters<typeof registry.stream>[2]>(args[2]),
        ),
      )) as DurableModels["stream"],
    complete: ((...args: Parameters<typeof registry.complete>) =>
      bridge<ReturnType<DurableModels["complete"]>>(
        registry.complete(
          bridge<Parameters<typeof registry.complete>[0]>(args[0]),
          bridge<Parameters<typeof registry.complete>[1]>(args[1]),
          bridge<Parameters<typeof registry.complete>[2]>(args[2]),
        ),
      )) as DurableModels["complete"],
    streamSimple: ((...args: Parameters<typeof registry.streamSimple>) =>
      bridge<ReturnType<DurableModels["streamSimple"]>>(
        registry.streamSimple(
          bridge<Parameters<typeof registry.streamSimple>[0]>(args[0]),
          bridge<Parameters<typeof registry.streamSimple>[1]>(args[1]),
          bridge<Parameters<typeof registry.streamSimple>[2]>(args[2]),
        ),
      )) as DurableModels["streamSimple"],
    completeSimple: ((...args: Parameters<typeof registry.streamSimple>) =>
      bridge<ReturnType<DurableModels["completeSimple"]>>(
        registry
          .streamSimple(
            bridge<Parameters<typeof registry.streamSimple>[0]>(args[0]),
            bridge<Parameters<typeof registry.streamSimple>[1]>(args[1]),
            bridge<Parameters<typeof registry.streamSimple>[2]>(args[2]),
          )
          .result(),
      )) as DurableModels["completeSimple"],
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
  } satisfies DurableModels;
  return models;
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
  const mode = options.mode ?? "full";
  const storageKey = dreamModeStorageKey(options.projectKey, mode);
  const dreamTools = options.dreamTools.createExtension(options.dreamTools.state, { mode });
  const instructions = mode === "light" ? buildLightDreamInstructions() : buildDreamInstructions();
  dreamRegistry.install(dreamTools.extension);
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

    let docCache: DreamRuntimeDoc | undefined;
    const readDoc = async (): Promise<DreamRuntimeDoc> => {
      if (docCache !== undefined) return docCache;
      const snapshot = await harness.snapshot(docToken, context);
      docCache = {
        projects: { ...(snapshot?.projects ?? {}) },
        checkpoints: { ...(snapshot?.checkpoints ?? {}) },
        ...(snapshot?.journal === undefined ? {} : { journal: { ...snapshot.journal } }),
        ...(snapshot?.progress === undefined ? {} : { progress: { ...snapshot.progress } }),
      };
      return docCache;
    };

    const agentConfig: AgentChange = {
      model: { provider: options.model.provider, modelId: options.model.id },
      thinkingLevel: options.model.thinking ?? "off",
      extensions: [dreamTools.extension],
      tools: [...dreamTools.tools],
      modelTools: [...dreamTools.tools],
      instructions,
      compaction: { enabled: true },
      maxTurns:
        options.maxToolTurns ??
        (mode === "light" ? DREAM_LIGHT_MAX_TOOL_TURNS : DREAM_MAX_TOOL_TURNS),
    };

    const prepareConversation = async (handoff: string | undefined): Promise<Conversation> => {
      const document = await readDoc();
      const existingId = document.projects[storageKey];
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
          current.projects[storageKey] = Number(conversationId);
        });
        if (docCache !== undefined) docCache.projects[storageKey] = Number(conversationId);
        if (handoff !== undefined) {
          await conversation.configure(agentConfig, context);
          await conversation.reset(handoff, context);
          await conversation.waitForIdle(context);
        }
        return conversation;
      }
      // On reopen, pi-durable resume() can replay an unfinished run from before a crash.
      // Abort first so the stale run is cancelled, then configure (which upgrades an
      // older compaction-disabled policy) and append to the same conversation.
      await conversation.abort(context);
      await conversation.configure(agentConfig, context);
      await conversation.waitForIdle(context);
      return conversation;
    };
    const resetConversation = async (): Promise<boolean> => {
      const document = await readDoc();
      const existingId = document.projects[storageKey];
      if (typeof existingId !== "number") return false;
      const conversation = await harness.conversation(existingId as ConversationId, context);
      if (conversation === undefined) return false;
      await conversation.abort(context);
      await conversation.configure(agentConfig, context);
      await conversation.reset(undefined, context);
      await conversation.waitForIdle(context);
      return true;
    };

    let liveSteer: ((text: string) => Promise<void>) | undefined;
    const checkpointStore: DreamCheckpointStore = {
      load: async (projectKey: string, storeMode?: DreamRunMode): Promise<DreamCheckpoint> => {
        const key =
          storeMode === undefined ? storageKey : dreamModeStorageKey(projectKey, storeMode);
        const document = await readDoc();
        return readCheckpoint(document.checkpoints[key], projectKey);
      },
      save: async (
        projectKey: string,
        checkpoint: DreamCheckpoint,
        storeMode?: DreamRunMode,
      ): Promise<void> => {
        const key =
          storeMode === undefined ? storageKey : dreamModeStorageKey(projectKey, storeMode);
        const serialized = JSON.stringify(checkpoint);
        await enqueueCommit(async (tx) => {
          const document = await tx.doc(docToken);
          document.checkpoints[key] = serialized;
        });
        if (docCache !== undefined) docCache.checkpoints[key] = serialized;
      },
    };

    const journalStore: DreamJournalStore = {
      load: async (
        projectKey: string,
        storeMode?: DreamRunMode,
      ): Promise<DreamJournalEntry | undefined> => {
        const key =
          storeMode === undefined ? storageKey : dreamModeStorageKey(projectKey, storeMode);
        const document = await readDoc();
        const raw = document.journal?.[key];
        if (raw === undefined) return undefined;
        try {
          return normalizeDreamJournal(JSON.parse(raw), projectKey);
        } catch {
          return undefined;
        }
      },
      save: async (
        projectKey: string,
        journal: DreamJournalEntry,
        storeMode?: DreamRunMode,
      ): Promise<void> => {
        const key =
          storeMode === undefined ? storageKey : dreamModeStorageKey(projectKey, storeMode);
        const serialized = JSON.stringify(journal);
        await enqueueCommit(async (tx) => {
          const document = await tx.doc(docToken);
          document.journal = {
            ...(document.journal ?? {}),
            [key]: serialized,
          };
        });
        if (docCache !== undefined) {
          docCache.journal = { ...(docCache.journal ?? {}), [key]: serialized };
        }
      },
    };

    // Mirror dream progress into the runtime document so /dual-mem dream-view
    // can show it read-only. Progress is advisory: a write failure is ignored.
    let pendingProgress: Record<string, string | number> | undefined;
    let progressFlush: Promise<void> | undefined;
    const flushProgress = (): Promise<void> => {
      if (progressFlush !== undefined) return progressFlush;
      progressFlush = (async () => {
        while (pendingProgress !== undefined) {
          const fields = pendingProgress;
          pendingProgress = undefined;
          try {
            await enqueueCommit(async (tx) => {
              const document = await tx.doc(docToken);
              document.progress = fields;
            });
            if (docCache !== undefined) docCache.progress = fields;
          } catch {
            // The dream outcome itself is unaffected; the panel keeps the last value.
          }
        }
      })().finally(() => {
        progressFlush = undefined;
      });
      return progressFlush;
    };
    const recordProgress = async (progress: DreamProgress): Promise<void> => {
      options.onProgress?.(progress);
      const fields: Record<string, string | number> = { updatedAt: new Date().toISOString() };
      for (const [key, value] of Object.entries(progress)) {
        if (typeof value === "string" || typeof value === "number") fields[key] = value;
      }
      pendingProgress = fields;
      await flushProgress();
    };
    const port: DreamConversationPort<Conversation, Submission> = {
      conversation: (handoff) => prepareConversation(handoff),
      reset: async (conversation, handoff) => {
        await conversation.reset(handoff, context);
        await conversation.waitForIdle(context);
      },
      submit: (conversation, draft) => conversation.submit(draft, context),
      wait: async (_conversation, submission) => {
        const settled = await submission.wait(context);
        if (settled.status === "done") {
          return {
            status: "done",
            answer: (settled as { readonly answer: number }).answer,
          };
        }
        return {
          status: "unanswered",
          reason: settled.reason,
          ...(settled.detail === undefined ? {} : { detail: settled.detail }),
        };
      },
      status: async (submission) => {
        const record = await submission.status(context);
        return {
          status: record.status,
          ...("entry" in record && record.entry !== undefined ? { entry: record.entry } : {}),
        };
      },
      abort: async (submission) => {
        await submission.abort(context);
      },
      abortConversation: async (conversation) => {
        await conversation.abort(context);
      },
      waitForIdle: async (conversation) => {
        await conversation.waitForIdle(context);
      },
      latestEntryId: async (conversation) => {
        const page = await conversation.entries({ order: "descending" }, 1, undefined, context);
        const newest = page.items[0];
        return newest === undefined ? 0 : Number(newest.id);
      },
      countEntriesAfter: async (conversation, afterEntryId) => {
        let modelCalls = 0;
        let toolCalls = 0;
        let cursor: Cursor | undefined;
        for (let pageIndex = 0; pageIndex < 10_000; pageIndex += 1) {
          const page = await conversation.entries(
            { order: "ascending", minEntryId: (afterEntryId + 1) as EntryId },
            500,
            cursor,
            context,
          );
          for (const entry of page.items) {
            if (Number(entry.id) <= afterEntryId) continue;
            if (entry.kind === "pi.assistant") modelCalls += 1;
            else if (entry.kind === "pi.tool-result") toolCalls += 1;
          }
          if (page.next === undefined) break;
          cursor = page.next;
        }
        return { modelCalls, toolCalls };
      },
    };
    return {
      executor: {
        run: (input, onStage, signal) =>
          runDreamTurn(input, port, {
            projectKey: options.projectKey,
            instructions,
            ...(options.contextWindow === undefined
              ? {}
              : { contextWindow: options.contextWindow }),
            loadJournal: (projectKey) => journalStore.load(projectKey, mode),
            mode,
            beginDreamToolRun: (runInput, toolResultBudgetChars) =>
              beginDreamToolRun(options.dreamTools.state, runInput, toolResultBudgetChars),
            getFinishedDreamResult: (runInput) =>
              getFinishedDreamResult(options.dreamTools.state, runInput),
            getStagedDreamProposalKeys: (runInput) =>
              getStagedDreamProposalKeys(options.dreamTools.state, runInput),
            onProgress: recordProgress,
            ...(onStage === undefined ? {} : { onStage }),
            onSteer: (steer) => {
              liveSteer = steer;
            },
            ...(options.retryDelaysMs === undefined
              ? {}
              : { retryDelaysMs: options.retryDelaysMs }),
            timeoutMs: options.runTimeoutMs ?? DREAM_RUN_TIMEOUT_MS,
            ...(signal === undefined ? {} : { signal }),
          }),
      },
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
      resetConversation,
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
