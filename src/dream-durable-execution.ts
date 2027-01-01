/**
 * One durable dream turn over a narrow conversation port: prompt/handoff
 * preparation, answer waiting, steer admission and settlement, and retry
 * classification. The durable runtime supplies the port, tool state and
 * progress sink; tests can drive the same turn with a fake conversation.
 */

import type { ProposalBundle } from "./bundle-store.js";
import { computeDreamToolResultBudget } from "./dream/tool-state.js";
import { buildDreamHandoff, type DreamJournalEntry, dreamHandoffBudget } from "./dream-journal.js";
import {
  buildDreamPrompt,
  buildDreamRoundRequestBlock,
  DREAM_PROPOSAL_TOOL_NAMES,
  type DreamSteerOutcome,
} from "./dream-prompt.js";
import { type DreamProgress, throwIfDreamAborted } from "./dream-run.js";
import type { DreamRunCost } from "./dream-run-records.js";
import {
  assertDreamPromptFitsContext,
  DreamExecutorError,
  type DreamExecutorResult,
  type DreamExecutorStage,
  type DreamRunInput,
} from "./dream-validation.js";
import { errorText } from "./errors.js";
import { estimateTokens } from "./injection.js";

const DREAM_PROVIDER_RETRY_DELAYS_MS = [1_000, 3_000] as const;

/** Overall wall-clock budget for one dream turn including retries. */
export const DREAM_RUN_TIMEOUT_MS = 30 * 60_000;

function abortError(): Error {
  const error = new Error("Dream cancelled.");
  error.name = "AbortError";
  return error;
}

type MutableDreamRunCost = { -readonly [Key in keyof DreamRunCost]: DreamRunCost[Key] };

function createDreamRunCost(): MutableDreamRunCost {
  return { modelCalls: 0, toolCalls: 0, promptChars: 0, estimatedTokens: 0 };
}

function addPromptCost(cost: MutableDreamRunCost, instructions: string, prompt: string): void {
  const promptChars = instructions.length + prompt.length;
  const estimatedTokens = estimateTokens(`${instructions}${prompt}`);
  cost.promptChars = Math.max(cost.promptChars, promptChars);
  cost.estimatedTokens = Math.max(cost.estimatedTokens, estimatedTokens);
}

async function snapshotEntryMarker<ConversationHandle, SubmissionHandle>(
  port: DreamConversationPort<ConversationHandle, SubmissionHandle>,
  conversation: ConversationHandle,
): Promise<number | undefined> {
  if (port.latestEntryId === undefined) return undefined;
  try {
    return await port.latestEntryId(conversation);
  } catch {
    return undefined;
  }
}

async function addEntryCounts<ConversationHandle, SubmissionHandle>(
  port: DreamConversationPort<ConversationHandle, SubmissionHandle>,
  conversation: ConversationHandle,
  afterEntryId: number | undefined,
  cost: MutableDreamRunCost,
): Promise<void> {
  if (afterEntryId === undefined || port.countEntriesAfter === undefined) return;
  try {
    const counts = await port.countEntriesAfter(conversation, afterEntryId);
    cost.modelCalls += counts.modelCalls;
    cost.toolCalls += counts.toolCalls;
  } catch {
    // Cost accounting is best effort and must never fail a dream run.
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

export function isRetryableDreamFailure(error: unknown): boolean {
  return (
    error instanceof DreamExecutorError &&
    error.retryable &&
    (error.stage === "provider" || error.stage === "validation")
  );
}

/** One input draft admitted through the conversation port. */
export interface DreamSubmissionDraft {
  readonly type: "input";
  readonly content: string;
  readonly whenBusy?: "steer" | "followUp" | "reject";
  readonly whenIdle?: "reject";
}

export interface DreamSubmissionStatus {
  readonly status: "queued" | "placed" | "done" | "unanswered";
  readonly entry?: number;
}

export type DreamSettledSubmission =
  | { readonly status: "done"; readonly answer: number }
  | { readonly status: "unanswered"; readonly reason: string; readonly detail?: unknown };

/**
 * Narrow conversation surface used by one dream turn: prepare the conversation,
 * submit inputs, wait/settle them, withdraw queued steers and abort/idle the run.
 */
export interface DreamConversationPort<ConversationHandle, SubmissionHandle> {
  /** Open or reopen the run conversation; apply the handoff only on a fresh one. */
  conversation(handoff: string | undefined): Promise<ConversationHandle>;
  /** Reset the conversation to a clean context before a retry attempt. */
  reset(conversation: ConversationHandle, handoff: string | undefined): Promise<void>;
  submit(conversation: ConversationHandle, draft: DreamSubmissionDraft): Promise<SubmissionHandle>;
  wait(
    conversation: ConversationHandle,
    submission: SubmissionHandle,
  ): Promise<DreamSettledSubmission>;
  status(submission: SubmissionHandle): Promise<DreamSubmissionStatus | undefined>;
  /** Withdraw one queued steer submission. */
  abort(submission: SubmissionHandle): Promise<void>;
  abortConversation(conversation: ConversationHandle): Promise<void>;
  waitForIdle(conversation: ConversationHandle): Promise<void>;
  /** Newest entry id before submitting this attempt; omitted disables entry-based counts. */
  latestEntryId?(conversation: ConversationHandle): Promise<number>;
  /** Count assistant and tool-result entries appended after `afterEntryId`. */
  countEntriesAfter?(
    conversation: ConversationHandle,
    afterEntryId: number,
  ): Promise<{ readonly modelCalls: number; readonly toolCalls: number }>;
}

export interface DreamFinishedRunResult {
  readonly report: string;
  readonly proposalBundles: readonly ProposalBundle[];
  readonly workModeComplaints?: readonly string[];
}

export interface DreamExecutionHooks {
  readonly projectKey: string;
  readonly instructions: string;
  readonly contextWindow?: number;
  readonly mode?: import("./dream-mode.js").DreamRunMode;
  readonly loadJournal: (projectKey: string) => Promise<DreamJournalEntry | undefined>;
  readonly beginDreamToolRun: (input: DreamRunInput, toolResultBudgetChars: number) => void;
  readonly getFinishedDreamResult: (input: DreamRunInput) => DreamFinishedRunResult | undefined;
  readonly getStagedDreamProposalKeys: (input: DreamRunInput) => readonly string[];
  readonly onProgress: (progress: DreamProgress) => Promise<void>;
  readonly onStage?: (stage: DreamExecutorStage) => void;
  /** Receives the live steer handle while the conversation runs, then undefined. */
  readonly onSteer?: (steer: ((text: string) => Promise<void>) | undefined) => void;
  readonly retryDelaysMs?: readonly number[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Run one dream input with provider/validation retries and steer settlement. */
export async function runDreamTurn<ConversationHandle, SubmissionHandle>(
  input: DreamRunInput,
  port: DreamConversationPort<ConversationHandle, SubmissionHandle>,
  hooks: DreamExecutionHooks,
): Promise<DreamExecutorResult> {
  const retryDelays = hooks.retryDelaysMs ?? DREAM_PROVIDER_RETRY_DELAYS_MS;
  const maxAttempts = retryDelays.length + 1;
  const timeoutMs = hooks.timeoutMs ?? DREAM_RUN_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (hooks.signal?.aborted === true) controller.abort();
  else hooks.signal?.addEventListener("abort", onExternalAbort, { once: true });
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs > 0) {
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timeoutTimer.unref?.();
  }
  const signal = controller.signal;
  const timeoutError = (): DreamExecutorError =>
    new DreamExecutorError("timeout", `Dream run timed out after ${timeoutMs} ms.`);
  const cost = createDreamRunCost();
  let attempt = 0;
  try {
    for (;;) {
      attempt += 1;
      throwIfDreamAborted(signal);
      await hooks.onProgress({
        outcome: "running",
        stage: "asking-model",
        ...(attempt > 1 ? { attempt, attempts: maxAttempts } : {}),
      });
      try {
        const result = await runDreamAttempt(input, port, hooks, signal, attempt, cost);
        await hooks.onProgress({ outcome: "completed" });
        return { ...result, cost: { ...cost } };
      } catch (error) {
        const aborted =
          signal.aborted === true || (error instanceof Error && error.name === "AbortError");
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
    const rawError = timedOut ? timeoutError() : error;
    const finalError =
      rawError instanceof DreamExecutorError && rawError.cost === undefined
        ? new DreamExecutorError(
            rawError.stage,
            rawError.message,
            { ...cost },
            { retryable: rawError.retryable },
          )
        : rawError;
    const aborted =
      !timedOut &&
      (hooks.signal?.aborted === true || (error instanceof Error && error.name === "AbortError"));
    await hooks.onProgress({
      outcome: aborted ? "skipped" : "failed",
      ...(attempt > 1 ? { attempt, attempts: maxAttempts } : {}),
      ...(finalError instanceof Error ? { error: finalError.message } : {}),
    });
    throw finalError;
  } finally {
    if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
    hooks.signal?.removeEventListener("abort", onExternalAbort);
  }
}

type AdmittedSteer<SubmissionHandle> = {
  readonly text: string;
  readonly submission: SubmissionHandle;
};

async function waitForAnswer<ConversationHandle, SubmissionHandle>(
  port: DreamConversationPort<ConversationHandle, SubmissionHandle>,
  conversation: ConversationHandle,
  prompt: string,
  signal: AbortSignal | undefined,
): Promise<DreamSettledSubmission> {
  throwIfDreamAborted(signal);
  const submission = await port.submit(conversation, { type: "input", content: prompt });
  if (signal?.aborted) {
    await port.abortConversation(conversation).catch(() => undefined);
    throwIfDreamAborted(signal);
  }
  if (signal === undefined) return port.wait(conversation, submission);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      void port
        .abortConversation(conversation)
        .catch(() => undefined)
        .finally(() => reject(abortError()));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([port.wait(conversation, submission), aborted]);
  } catch (error) {
    if (signal.aborted) throw abortError();
    throw error;
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

async function settleSteers<ConversationHandle, SubmissionHandle>(
  port: DreamConversationPort<ConversationHandle, SubmissionHandle>,
  conversation: ConversationHandle,
  admitted: readonly AdmittedSteer<SubmissionHandle>[],
  answerId: number | undefined,
): Promise<readonly DreamSteerOutcome[]> {
  if (admitted.length === 0) return [];
  const outcomes: DreamSteerOutcome[] = [];
  let abortConversation = false;
  for (const steer of admitted) {
    const record = await port.status(steer.submission).catch(() => undefined);
    const entry = record?.entry;
    const placed =
      answerId !== undefined &&
      entry !== undefined &&
      (record?.status === "placed" || record?.status === "done") &&
      Number(entry) < Number(answerId);
    if (!placed) {
      if (record?.status === "queued") {
        await port.abort(steer.submission).catch(() => undefined);
      } else if (entry !== undefined) {
        abortConversation = true;
      }
    }
    outcomes.push({ text: steer.text, placed });
  }
  if (abortConversation) {
    await port.abortConversation(conversation).catch(() => undefined);
    await port.waitForIdle(conversation).catch(() => undefined);
  }
  return outcomes;
}

async function runDreamAttempt<ConversationHandle, SubmissionHandle>(
  input: DreamRunInput,
  port: DreamConversationPort<ConversationHandle, SubmissionHandle>,
  hooks: DreamExecutionHooks,
  signal: AbortSignal | undefined,
  attempt: number,
  cost: MutableDreamRunCost,
): Promise<DreamExecutorResult> {
  throwIfDreamAborted(signal);
  if (input.projectKey !== hooks.projectKey) {
    throw new DreamExecutorError(
      "validation",
      `Durable dream runtime opened for project ${hooks.projectKey}, got ${input.projectKey}`,
    );
  }
  const prompt = buildDreamPrompt(input);
  const contextWindow = hooks.contextWindow ?? input.contextWindow;
  const promptChars = hooks.instructions.length + prompt.length;
  addPromptCost(cost, hooks.instructions, prompt);
  assertDreamPromptFitsContext(prompt, contextWindow, hooks.instructions.length);
  const journal = await hooks.loadJournal(hooks.projectKey).catch(() => undefined);
  const handoff = buildDreamHandoff(journal, {
    checkpoint: input.checkpoint,
    ...((input.mode ?? hooks.mode) === undefined ? {} : { mode: input.mode ?? hooks.mode }),
    maxChars: dreamHandoffBudget(promptChars, contextWindow),
  });
  hooks.beginDreamToolRun(input, computeDreamToolResultBudget(contextWindow, promptChars));
  hooks.onStage?.("provider");

  const admittedSteers: AdmittedSteer<SubmissionHandle>[] = [];
  let steerChain: Promise<void> = Promise.resolve();
  let steers: readonly DreamSteerOutcome[] = [];
  let attemptConversation: ConversationHandle | undefined;
  let attemptEntryMarker: number | undefined;
  let entriesCounted = false;
  try {
    const conversation = await port.conversation(handoff);
    attemptConversation = conversation;
    if (attempt > 1) {
      await port.reset(conversation, handoff);
    }
    throwIfDreamAborted(signal);
    const entryMarker = await snapshotEntryMarker(port, conversation);
    attemptEntryMarker = entryMarker;
    const liveSteer = (text: string): Promise<void> => {
      const task = steerChain.then(async () => {
        const submission = await port.submit(conversation, {
          type: "input",
          content: buildDreamRoundRequestBlock(text),
          whenBusy: "steer",
          whenIdle: "reject",
        });
        admittedSteers.push({ text, submission });
      });
      steerChain = task.catch(() => undefined);
      return task;
    };
    hooks.onSteer?.(liveSteer);
    const settled = await waitForAnswer(port, conversation, prompt, signal);
    hooks.onSteer?.(undefined);
    await steerChain;
    steers = await settleSteers(
      port,
      conversation,
      admittedSteers,
      settled.status === "done" ? settled.answer : undefined,
    );
    await addEntryCounts(port, conversation, entryMarker, cost);
    entriesCounted = true;
    throwIfDreamAborted(signal);
    const finished = () => hooks.getFinishedDreamResult(input);
    if (settled.status !== "done" && finished() === undefined) {
      const detail = settled.detail === undefined ? "" : ` (${JSON.stringify(settled.detail)})`;
      throw new DreamExecutorError(
        "provider",
        `dream model returned no answer: ${settled.reason}${detail}`,
        undefined,
        { retryable: settled.reason !== "turn_limit" },
      );
    }
  } catch (error) {
    hooks.onSteer?.(undefined);
    if (attemptConversation !== undefined && attemptEntryMarker !== undefined && !entriesCounted) {
      await addEntryCounts(port, attemptConversation, attemptEntryMarker, cost);
      entriesCounted = true;
    }
    if (signal?.aborted) throw abortError();
    if (error instanceof Error && error.name === "AbortError") throw error;
    if (error instanceof DreamExecutorError) throw error;
    throw new DreamExecutorError("provider", errorText(error));
  }

  throwIfDreamAborted(signal);
  hooks.onStage?.("validation");
  const finishedResult = hooks.getFinishedDreamResult(input);
  if (finishedResult !== undefined) {
    return {
      report: finishedResult.report,
      // Legacy JSON proposals are @test-only; production runs stage proposal bundles via tools.
      proposals: [],
      proposalBundles: finishedResult.proposalBundles,
      ...(finishedResult.workModeComplaints === undefined
        ? {}
        : { workModeComplaints: finishedResult.workModeComplaints }),
      ...(steers.length === 0 ? {} : { steers }),
    };
  }
  const finishTool = DREAM_PROPOSAL_TOOL_NAMES.finishDream;
  const stagedKeys = hooks.getStagedDreamProposalKeys(input);
  const message =
    stagedKeys.length > 0
      ? `dream model finished without calling ${finishTool}; legacy JSON or plain-text replies are rejected, and staged proposal bundle(s) ${stagedKeys.join(", ")} were not saved. Call ${finishTool} to validate and persist staged proposals.`
      : `dream model finished without calling ${finishTool}; every dream run must end with ${finishTool}({ report }).`;
  throw new DreamExecutorError("validation", message);
}
