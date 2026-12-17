import { describe, expect, it } from "vitest";
import { DreamExecutorError, type DreamRunInput } from "../../src/dream.js";
import {
  DREAM_DURABLE_UNIMPLEMENTED_MESSAGE,
  DurableDreamCheckpointStore,
  DurableDreamExecutor,
} from "../../src/dream-durable.js";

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
  checkpoint: {
    version: 1,
    projectKey: "project",
    rounds: 0,
    lastScannedIds: [],
    pendingArchive: [],
    updatedAt: "2026-12-17T00:00:00.000Z",
  },
};

describe("pi-durable dream adapter stubs", () => {
  it("fails closed instead of pretending to run", async () => {
    const executor = new DurableDreamExecutor();
    const error = await executor.run(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DreamExecutorError);
    expect((error as Error).message).toContain(DREAM_DURABLE_UNIMPLEMENTED_MESSAGE);
  });

  it("fails closed for checkpoint storage", async () => {
    const store = new DurableDreamCheckpointStore();
    await expect(store.load("project")).rejects.toThrow(DREAM_DURABLE_UNIMPLEMENTED_MESSAGE);
    await expect(store.save("project", input.checkpoint)).rejects.toThrow(
      DREAM_DURABLE_UNIMPLEMENTED_MESSAGE,
    );
  });
});
