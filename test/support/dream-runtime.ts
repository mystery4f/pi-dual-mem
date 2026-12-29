/**
 * Test seams for the durable-only dream runtime: a scripted executor that
 * builds and validates prompts like the pi-durable executor, plus in-memory
 * checkpoint stores and an opener for the extension's openDreamRuntime hook.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { DurableDreamRuntime, DurableDreamRuntimeOptions } from "../../src/dream-durable.js";
import {
  type DreamCheckpoint,
  type DreamCheckpointStore,
  type DreamJournalEntry,
  type DreamJournalStore,
  normalizeCheckpoint,
  normalizeDreamJournal,
} from "../../src/dream-journal.js";
import { type DreamRunMode, dreamModeStorageKey } from "../../src/dream-mode.js";
import { buildDreamPrompt } from "../../src/dream-prompt.js";
import { type DreamExecutor, throwIfDreamAborted } from "../../src/dream-run.js";
import {
  assertDreamPromptFitsContext,
  DreamExecutorError,
  type DreamExecutorResult,
  type DreamExecutorStage,
  type DreamRunInput,
  validateDreamResult,
} from "../../src/dream-validation.js";

export type DreamComplete = (prompt: string, signal?: AbortSignal) => Promise<string> | string;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function scriptedDreamExecutor(complete: DreamComplete): DreamExecutor {
  return {
    async run(
      input: DreamRunInput,
      onStage?: (stage: DreamExecutorStage) => void,
      signal?: AbortSignal,
    ): Promise<DreamExecutorResult> {
      const prompt = buildDreamPrompt(input);
      assertDreamPromptFitsContext(prompt, input.contextWindow);
      throwIfDreamAborted(signal);
      let raw: string;
      onStage?.("provider");
      try {
        raw = await complete(prompt, signal);
        throwIfDreamAborted(signal);
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new DreamExecutorError("provider", errorMessage(error));
      }
      onStage?.("validation");
      return validateDreamResult(raw, input);
    },
  };
}
export function memoryDreamCheckpointStore(): DreamCheckpointStore {
  const checkpoints = new Map<string, DreamCheckpoint>();
  const keyOf = (projectKey: string, mode?: DreamRunMode) =>
    mode === undefined ? projectKey : dreamModeStorageKey(projectKey, mode);
  return {
    async load(projectKey: string, mode?: DreamRunMode): Promise<DreamCheckpoint> {
      const stored = checkpoints.get(keyOf(projectKey, mode));
      return stored === undefined
        ? normalizeCheckpoint(undefined, projectKey)
        : normalizeCheckpoint(structuredClone(stored), projectKey);
    },
    async save(
      projectKey: string,
      checkpoint: DreamCheckpoint,
      mode?: DreamRunMode,
    ): Promise<void> {
      checkpoints.set(keyOf(projectKey, mode), structuredClone(checkpoint));
    },
  };
}

export function memoryDreamJournalStore(): DreamJournalStore {
  const journals = new Map<string, DreamJournalEntry>();
  const keyOf = (projectKey: string, mode?: DreamRunMode) =>
    mode === undefined ? projectKey : dreamModeStorageKey(projectKey, mode);
  return {
    async load(projectKey: string, mode?: DreamRunMode): Promise<DreamJournalEntry | undefined> {
      const stored = journals.get(keyOf(projectKey, mode));
      return stored === undefined
        ? undefined
        : normalizeDreamJournal(structuredClone(stored), projectKey);
    },
    async save(projectKey: string, journal: DreamJournalEntry, mode?: DreamRunMode): Promise<void> {
      journals.set(keyOf(projectKey, mode), structuredClone(journal));
    },
  };
}

export function fakeDreamRuntimeOpener(
  complete: DreamComplete,
  options: {
    readonly checkpointStore?: DreamCheckpointStore;
    readonly journalStore?: DreamJournalStore;
    readonly onOpen?: () => void;
    readonly onClose?: () => void;
    readonly resetConversation?: () => boolean | Promise<boolean>;
  } = {},
): (options: DurableDreamRuntimeOptions) => Promise<DurableDreamRuntime> {
  const checkpointStore = options.checkpointStore ?? memoryDreamCheckpointStore();
  const journalStore = options.journalStore ?? memoryDreamJournalStore();
  return async () => {
    options.onOpen?.();
    return {
      executor: scriptedDreamExecutor(complete),
      checkpointStore,
      journalStore,
      resetConversation: async () => (await options.resetConversation?.()) ?? false,
      steer: async () => {
        const error = new Error("Conversation idle");
        error.name = "ConversationIdle";
        throw error;
      },
      close: async () => {
        options.onClose?.();
      },
    };
  };
}
