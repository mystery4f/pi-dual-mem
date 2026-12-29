import { describe, expect, it } from "vitest";
import {
  type DreamConversationPort,
  type DreamExecutionHooks,
  type DreamSettledSubmission,
  type DreamSubmissionDraft,
  type DreamSubmissionStatus,
  runDreamTurn,
} from "../../src/dream-durable-execution.js";
import type { DreamCheckpoint } from "../../src/dream-journal.js";
import { buildDreamPrompt, buildDreamRoundRequestBlock } from "../../src/dream-prompt.js";
import type { DreamProgress } from "../../src/dream-run.js";
import { DreamExecutorError, type DreamRunInput } from "../../src/dream-validation.js";
import { estimateTokens } from "../../src/injection.js";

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
  findings: { duplicates: [], nearDuplicates: [], neverUsed: [], stale: [], overBudget: [] },
  activeDomains: [],
  definedDomains: [],
  candidateSummaries: [],
  checkpoint,
};

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeConversation {
  readonly id: number;
  readonly transcript: DreamSubmissionDraft[];
}

interface FakeSubmission {
  readonly id: number;
  readonly conversation: FakeConversation;
  readonly draft: DreamSubmissionDraft;
}

interface FakePortHandlers {
  readonly wait: (submission: FakeSubmission) => Promise<DreamSettledSubmission>;
  readonly status?: (
    submission: FakeSubmission,
  ) => DreamSubmissionStatus | undefined | Promise<DreamSubmissionStatus | undefined>;
  readonly onSubmitted?: (submission: FakeSubmission) => void;
  readonly abortConversation?: (conversation: FakeConversation) => Promise<void> | void;
  readonly waitForIdle?: (conversation: FakeConversation) => Promise<void> | void;
  readonly latestEntryId?: (conversation: FakeConversation) => Promise<number>;
  readonly countEntriesAfter?: (
    conversation: FakeConversation,
    afterEntryId: number,
  ) => Promise<{ modelCalls: number; toolCalls: number }>;
}

class FakeConversationPort implements DreamConversationPort<FakeConversation, FakeSubmission> {
  readonly handoffs: Array<string | undefined> = [];
  readonly drafts: DreamSubmissionDraft[] = [];
  readonly submissions: FakeSubmission[] = [];
  readonly abortedSubmissions: FakeSubmission[] = [];
  readonly idleWaits: FakeConversation[] = [];
  abortConversations = 0;
  readonly resets: Array<{ conversation: FakeConversation; handoff: string | undefined }> = [];
  private nextConversation = 0;
  private currentConversation: FakeConversation | undefined;
  private nextSubmission = 0;

  constructor(private readonly handlers: FakePortHandlers) {}

  async conversation(handoff: string | undefined): Promise<FakeConversation> {
    this.handoffs.push(handoff);
    if (this.currentConversation === undefined) {
      this.nextConversation += 1;
      this.currentConversation = { id: this.nextConversation, transcript: [] };
    }
    return this.currentConversation;
  }

  async reset(conversation: FakeConversation, handoff: string | undefined): Promise<void> {
    this.resets.push({ conversation, handoff });
    conversation.transcript.length = 0;
  }

  async submit(
    conversation: FakeConversation,
    draft: DreamSubmissionDraft,
  ): Promise<FakeSubmission> {
    this.drafts.push(draft);
    conversation.transcript.push(draft);
    this.nextSubmission += 1;
    const submission = { id: this.nextSubmission, conversation, draft };
    this.submissions.push(submission);
    this.handlers.onSubmitted?.(submission);
    return submission;
  }

  wait(
    _conversation: FakeConversation,
    submission: FakeSubmission,
  ): Promise<DreamSettledSubmission> {
    return this.handlers.wait(submission);
  }

  async status(submission: FakeSubmission): Promise<DreamSubmissionStatus | undefined> {
    return this.handlers.status?.(submission) ?? { status: "queued" };
  }

  async abort(submission: FakeSubmission): Promise<void> {
    this.abortedSubmissions.push(submission);
  }

  async abortConversation(conversation: FakeConversation): Promise<void> {
    this.abortConversations += 1;
    await this.handlers.abortConversation?.(conversation);
  }

  async waitForIdle(conversation: FakeConversation): Promise<void> {
    this.idleWaits.push(conversation);
    await this.handlers.waitForIdle?.(conversation);
  }

  async latestEntryId(conversation: FakeConversation): Promise<number> {
    return this.handlers.latestEntryId?.(conversation) ?? 0;
  }

  async countEntriesAfter(
    conversation: FakeConversation,
    afterEntryId: number,
  ): Promise<{ modelCalls: number; toolCalls: number }> {
    return (
      this.handlers.countEntriesAfter?.(conversation, afterEntryId) ?? {
        modelCalls: 0,
        toolCalls: 0,
      }
    );
  }
}

function baseHooks(
  progress: DreamProgress[],
  overrides: Partial<DreamExecutionHooks> = {},
): DreamExecutionHooks {
  return {
    projectKey: "project",
    instructions: "dream instructions",
    loadJournal: async () => undefined,
    beginDreamToolRun: () => {},
    getFinishedDreamResult: () => ({ report: "done", proposalBundles: [] }),
    getStagedDreamProposalKeys: () => [],
    onProgress: async (value) => {
      progress.push(value);
    },
    ...overrides,
  };
}

describe("durable dream turn execution", () => {
  it("admits a live steer once and reports it placed before the answer", async () => {
    const promptSubmitted = deferred<FakeSubmission>();
    const answer = deferred<DreamSettledSubmission>();
    const port = new FakeConversationPort({
      onSubmitted: (submission) => {
        if (submission.draft.whenBusy !== "steer") promptSubmitted.resolve(submission);
      },
      wait: (submission) => {
        if (submission.draft.whenBusy === "steer") {
          return Promise.reject(new Error("steer wait must not be called"));
        }
        return answer.promise;
      },
      status: (submission) =>
        submission.draft.whenBusy === "steer" ? { status: "placed", entry: 5 } : undefined,
    });
    const progress: DreamProgress[] = [];
    let liveSteer: ((text: string) => Promise<void>) | undefined;
    const resultPromise = runDreamTurn(
      input,
      port,
      baseHooks(progress, {
        onSteer: (steer) => {
          liveSteer = steer;
        },
      }),
    );

    const prompt = await promptSubmitted.promise;
    expect(prompt.draft).toEqual({ type: "input", content: expect.any(String) });
    expect(liveSteer).toBeTypeOf("function");
    await liveSteer?.("focus the docs");

    answer.resolve({ status: "done", answer: 10 });
    const result = await resultPromise;

    expect(result).toMatchObject({
      report: "done",
      proposals: [],
      proposalBundles: [],
      steers: [{ text: "focus the docs", placed: true }],
    });
    expect(port.drafts).toHaveLength(2);
    expect(port.drafts[1]).toEqual({
      type: "input",
      content: buildDreamRoundRequestBlock("focus the docs"),
      whenBusy: "steer",
      whenIdle: "reject",
    });
    expect(port.abortedSubmissions).toEqual([]);
    expect(port.abortConversations).toBe(0);
    expect(port.idleWaits).toEqual([]);
    expect(liveSteer).toBeUndefined();
    expect(progress.at(-1)).toEqual({ outcome: "completed" });
  });

  it("withdraws a queued unplaced steer and reports it placed false", async () => {
    const promptSubmitted = deferred<FakeSubmission>();
    const answer = deferred<DreamSettledSubmission>();
    const port = new FakeConversationPort({
      onSubmitted: (submission) => {
        if (submission.draft.whenBusy !== "steer") promptSubmitted.resolve(submission);
      },
      wait: () => answer.promise,
      status: (submission) =>
        submission.draft.whenBusy === "steer" ? { status: "queued" } : undefined,
    });
    const progress: DreamProgress[] = [];
    let liveSteer: ((text: string) => Promise<void>) | undefined;
    const resultPromise = runDreamTurn(
      input,
      port,
      baseHooks(progress, {
        onSteer: (steer) => {
          liveSteer = steer;
        },
      }),
    );

    await promptSubmitted.promise;
    await liveSteer?.("late note");
    answer.resolve({ status: "done", answer: 10 });
    const result = await resultPromise;

    expect(result.steers).toEqual([{ text: "late note", placed: false }]);
    expect(port.abortedSubmissions).toHaveLength(1);
    expect(port.abortedSubmissions[0]?.draft.whenBusy).toBe("steer");
    expect(port.abortConversations).toBe(0);
    expect(port.idleWaits).toEqual([]);
  });

  it("aborts the conversation when an unplaced steer was placed at or after the answer", async () => {
    const promptSubmitted = deferred<FakeSubmission>();
    const answer = deferred<DreamSettledSubmission>();
    const port = new FakeConversationPort({
      onSubmitted: (submission) => {
        if (submission.draft.whenBusy !== "steer") promptSubmitted.resolve(submission);
      },
      wait: () => answer.promise,
      status: (submission) =>
        submission.draft.whenBusy === "steer" ? { status: "placed", entry: 12 } : undefined,
    });
    const progress: DreamProgress[] = [];
    let liveSteer: ((text: string) => Promise<void>) | undefined;
    const resultPromise = runDreamTurn(
      input,
      port,
      baseHooks(progress, {
        onSteer: (steer) => {
          liveSteer = steer;
        },
      }),
    );

    await promptSubmitted.promise;
    await liveSteer?.("too late");
    answer.resolve({ status: "done", answer: 10 });
    const result = await resultPromise;

    expect(result.steers).toEqual([{ text: "too late", placed: false }]);
    expect(port.abortedSubmissions).toEqual([]);
    expect(port.abortConversations).toBe(1);
    expect(port.idleWaits).toHaveLength(1);
  });

  it("aborts the conversation and rejects with AbortError when the signal races the answer wait", async () => {
    const waitStarted = deferred<FakeSubmission>();
    const port = new FakeConversationPort({
      wait: (submission) => {
        waitStarted.resolve(submission);
        return new Promise<DreamSettledSubmission>(() => {});
      },
    });
    const controller = new AbortController();
    const progress: DreamProgress[] = [];
    const resultPromise = runDreamTurn(
      input,
      port,
      baseHooks(progress, { signal: controller.signal }),
    );

    await waitStarted.promise;
    controller.abort();
    const error = await resultPromise.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("AbortError");
    expect((error as Error).message).toBe("Dream cancelled.");
    expect(port.abortConversations).toBe(1);
    expect(port.handoffs).toHaveLength(1);
    expect(progress.at(-1)).toEqual({ outcome: "skipped", error: "Dream cancelled." });
  });

  it("exhausts provider retries after three attempts with one validation of the final failure", async () => {
    const port = new FakeConversationPort({
      wait: async () => ({ status: "unanswered", reason: "error", detail: { code: "boom" } }),
    });
    const progress: DreamProgress[] = [];
    const stages: string[] = [];
    let toolRuns = 0;
    const error = await runDreamTurn(
      input,
      port,
      baseHooks(progress, {
        retryDelaysMs: [0, 0],
        getFinishedDreamResult: () => undefined,
        beginDreamToolRun: () => {
          toolRuns += 1;
        },
        onStage: (stage) => {
          stages.push(stage);
        },
      }),
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as DreamExecutorError).stage).toBe("provider");
    expect((error as DreamExecutorError).message).toBe(
      'dream model returned no answer: error ({"code":"boom"}) (after 3 attempts)',
    );
    expect(port.handoffs).toHaveLength(3);
    expect(port.drafts).toHaveLength(3);
    expect(port.resets).toHaveLength(2);
    expect(port.resets.map((entry) => entry.conversation.id)).toEqual([1, 1]);
    expect(port.resets.map((entry) => entry.handoff)).toEqual(port.handoffs.slice(1));
    expect(port.submissions.map((submission) => submission.conversation.id)).toEqual([1, 1, 1]);
    expect(port.submissions[0]?.conversation.transcript).toHaveLength(1);
    expect(toolRuns).toBe(3);
    expect(stages).toEqual(["provider", "provider", "provider"]);
    expect(progress.map((value) => value.outcome)).toEqual([
      "running",
      "running",
      "running",
      "failed",
    ]);
    expect(progress[1]).toMatchObject({ outcome: "running", attempt: 2, attempts: 3 });
    expect(progress[2]).toMatchObject({ outcome: "running", attempt: 3, attempts: 3 });
    expect(progress[3]).toMatchObject({ outcome: "failed", attempt: 3, attempts: 3 });
    expect(progress[3]?.error).toContain("after 3 attempts");
  });

  it("times out a stalled answer wait, aborts the conversation and reports a timeout", async () => {
    const waitStarted = deferred<FakeSubmission>();
    const port = new FakeConversationPort({
      wait: (submission) => {
        waitStarted.resolve(submission);
        return new Promise<DreamSettledSubmission>(() => {});
      },
    });
    const progress: DreamProgress[] = [];
    const resultPromise = runDreamTurn(input, port, baseHooks(progress, { timeoutMs: 20 })).catch(
      (caught: unknown) => caught,
    );
    await waitStarted.promise;
    const error = await resultPromise;
    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as DreamExecutorError).stage).toBe("timeout");
    expect((error as DreamExecutorError).message).toContain("timed out after 20 ms");
    expect(port.abortConversations).toBe(1);
    expect(progress.at(-1)).toMatchObject({ outcome: "failed" });
    expect(progress.at(-1)?.error).toContain("timed out after 20 ms");
  });

  it("exhausts validation retries with the staged-proposal refusal and a validation-stage error", async () => {
    const port = new FakeConversationPort({
      wait: async (submission) => ({ status: "done", answer: submission.id + 100 }),
    });
    const progress: DreamProgress[] = [];
    const stages: string[] = [];
    const error = await runDreamTurn(
      input,
      port,
      baseHooks(progress, {
        retryDelaysMs: [0, 0],
        getFinishedDreamResult: () => undefined,
        getStagedDreamProposalKeys: () => ["proposal-bundle-1"],
        onStage: (stage) => {
          stages.push(stage);
        },
      }),
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as DreamExecutorError).stage).toBe("validation");
    expect((error as DreamExecutorError).message).toContain(
      "dream model finished without calling dream_finish_dream",
    );
    expect((error as DreamExecutorError).message).toContain("proposal-bundle-1");
    expect((error as DreamExecutorError).message).toContain("(after 3 attempts)");
    expect(port.handoffs).toHaveLength(3);
    expect(stages).toEqual([
      "provider",
      "validation",
      "provider",
      "validation",
      "provider",
      "validation",
    ]);
    expect(progress.map((value) => value.outcome)).toEqual([
      "running",
      "running",
      "running",
      "failed",
    ]);
    expect(progress[3]).toMatchObject({ outcome: "failed", attempt: 3, attempts: 3 });
  });

  it("returns finished proposal bundles for the report notice", async () => {
    const pendingBundle = {
      version: 1 as const,
      id: "pending-bundle-1",
      projectKey: "project",
      summary: "Update preference",
      operations: [
        {
          action: "upsert" as const,
          scope: "global" as const,
          category: "preference" as const,
          name: "prefers concise replies",
          content: "Prefers concise replies.",
          baseline: "test-baseline",
        },
      ],
      status: "pending" as const,
      source: "dream" as const,
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };
    const port = new FakeConversationPort({
      wait: async (submission) => ({ status: "done", answer: submission.id + 100 }),
    });
    const progress: DreamProgress[] = [];
    const result = await runDreamTurn(
      input,
      port,
      baseHooks(progress, {
        getFinishedDreamResult: () => ({ report: "done", proposalBundles: [pendingBundle] }),
      }),
    );
    expect(result).toMatchObject({
      report: "done",
      proposals: [],
      proposalBundles: [pendingBundle],
    });
  });
  it("reports prompt size and new entry counts in the result cost", async () => {
    const markers: number[] = [];
    const port = new FakeConversationPort({
      wait: async (submission) => ({ status: "done", answer: submission.id }),
      latestEntryId: async () => 41,
      countEntriesAfter: async (_conversation, afterEntryId) => {
        markers.push(afterEntryId);
        return { modelCalls: 3, toolCalls: 7 };
      },
    });
    const result = await runDreamTurn(input, port, baseHooks([]));
    const draft = port.drafts[0];
    const prompt = draft !== undefined && "content" in draft ? draft.content : "";
    expect(markers).toEqual([41]);
    expect(result.cost).toEqual({
      modelCalls: 3,
      toolCalls: 7,
      promptChars: "dream instructions".length + prompt.length,
      estimatedTokens: estimateTokens(`dream instructions${prompt}`),
    });
  });

  it("attaches accumulated cost to a validation failure", async () => {
    const port = new FakeConversationPort({
      wait: async (submission) => ({ status: "done", answer: submission.id }),
      latestEntryId: async () => 12,
      countEntriesAfter: async () => ({ modelCalls: 2, toolCalls: 4 }),
    });
    const error = await runDreamTurn(
      input,
      port,
      baseHooks([], {
        retryDelaysMs: [],
        getFinishedDreamResult: () => {
          throw new DreamExecutorError("validation", "validation exploded");
        },
      }),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as DreamExecutorError).cost).toMatchObject({ modelCalls: 2, toolCalls: 4 });
  });

  it("keeps entry counts when a failed model wait appended entries", async () => {
    const port = new FakeConversationPort({
      wait: async () => {
        throw new Error("wait crashed");
      },
      latestEntryId: async () => 20,
      countEntriesAfter: async () => ({ modelCalls: 1, toolCalls: 2 }),
    });
    const error = await runDreamTurn(input, port, baseHooks([], { retryDelaysMs: [] })).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as DreamExecutorError).stage).toBe("provider");
    expect((error as DreamExecutorError).cost).toMatchObject({ modelCalls: 1, toolCalls: 2 });
  });

  it("keeps entry counts when a timed-out attempt appended entries", async () => {
    const waitStarted = deferred<FakeSubmission>();
    const port = new FakeConversationPort({
      wait: (submission) => {
        waitStarted.resolve(submission);
        return new Promise<DreamSettledSubmission>(() => {});
      },
      latestEntryId: async () => 7,
      countEntriesAfter: async () => ({ modelCalls: 2, toolCalls: 1 }),
    });
    const resultPromise = runDreamTurn(input, port, baseHooks([], { timeoutMs: 20 })).catch(
      (caught: unknown) => caught,
    );
    await waitStarted.promise;
    const error = await resultPromise;
    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as DreamExecutorError).stage).toBe("timeout");
    expect((error as DreamExecutorError).cost).toMatchObject({ modelCalls: 2, toolCalls: 1 });
  });

  it("aggregates model and tool counts across retry attempts", async () => {
    const markers: number[] = [];
    let markerCalls = 0;
    let waitCalls = 0;
    let finishedCalls = 0;
    const port = new FakeConversationPort({
      wait: async (submission) => {
        waitCalls += 1;
        if (waitCalls === 1) return { status: "unanswered", reason: "error" };
        return { status: "done", answer: submission.id };
      },
      latestEntryId: async () => {
        markerCalls += 1;
        return markerCalls === 1 ? 10 : 20;
      },
      countEntriesAfter: async (_conversation, afterEntryId) => {
        markers.push(afterEntryId);
        return afterEntryId === 10
          ? { modelCalls: 2, toolCalls: 1 }
          : { modelCalls: 3, toolCalls: 2 };
      },
    });
    const result = await runDreamTurn(
      input,
      port,
      baseHooks([], {
        retryDelaysMs: [0],
        getFinishedDreamResult: () => {
          finishedCalls += 1;
          return finishedCalls === 1 ? undefined : { report: "done", proposalBundles: [] };
        },
      }),
    );
    expect(markers).toEqual([10, 20]);
    expect(port.resets).toHaveLength(1);
    expect(result.cost).toMatchObject({ modelCalls: 5, toolCalls: 3 });
  });

  it("records prompt cost before rejecting an oversized context window", async () => {
    const port = new FakeConversationPort({
      wait: async (submission) => ({ status: "done", answer: submission.id }),
    });
    const prompt = buildDreamPrompt(input);
    const error = await runDreamTurn(input, port, baseHooks([], { contextWindow: 1 })).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as DreamExecutorError).stage).toBe("context");
    expect(port.handoffs).toEqual([]);
    expect((error as DreamExecutorError).cost).toEqual({
      modelCalls: 0,
      toolCalls: 0,
      promptChars: "dream instructions".length + prompt.length,
      estimatedTokens: estimateTokens(`dream instructions${prompt}`),
    });
  });
});
