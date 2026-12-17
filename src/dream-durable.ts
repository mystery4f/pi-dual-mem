import type {
  DreamCheckpoint,
  DreamCheckpointStore,
  DreamExecutor,
  DreamExecutorResult,
  DreamRunInput,
} from "./dream.js";
import { DreamExecutorError } from "./dream.js";

/**
 * Reserved stub for a future @earendil-works/pi-durable backed dream runtime.
 *
 * ADR-0028 already separates the two future-runtime seams:
 * - DreamExecutor turns DreamRunInput into a validated { report, proposals } result.
 * - DreamCheckpointStore loads and saves the per-project dream thread state.
 *
 * A future durable implementation belongs here instead of replacing the T0/T1 stores,
 * candidate validation, or the host scan/consume flow:
 * - open a pi-durable Harness over SQLite or JSONL storage with the configured model;
 * - keep one durable Conversation (or Task) per project as the dream thread;
 * - build the prompt from DreamRunInput, submit it, wait for the answer, and pass the
 *   text through the shared validation before returning;
 * - store checkpoint data through pi-durable documents or recovery records.
 *
 * Until then both classes fail closed rather than pretending to succeed.
 */
export const DREAM_DURABLE_UNIMPLEMENTED_MESSAGE =
  "DurableDreamExecutor is not implemented yet; use LocalDreamExecutor or implement the pi-durable adapter described in src/dream-durable.ts";

/** Options reserved for the future pi-durable harness wiring. */
export interface DurableDreamExecutorOptions {
  /** Placeholder for pi-durable storage/Harness options; add typed fields with the dependency. */
  readonly storage?: unknown;
}

/** Placeholder for a pi-durable Harness/Conversation backed DreamExecutor. */
export class DurableDreamExecutor implements DreamExecutor {
  constructor(_options: DurableDreamExecutorOptions = {}) {}

  async run(_input: DreamRunInput): Promise<DreamExecutorResult> {
    throw new DreamExecutorError("provider", DREAM_DURABLE_UNIMPLEMENTED_MESSAGE);
  }
}

/** Placeholder for a pi-durable document backed DreamCheckpointStore. */
export class DurableDreamCheckpointStore implements DreamCheckpointStore {
  async load(_projectKey: string): Promise<DreamCheckpoint> {
    throw new Error(DREAM_DURABLE_UNIMPLEMENTED_MESSAGE);
  }

  async save(_projectKey: string, _checkpoint: DreamCheckpoint): Promise<void> {
    throw new Error(DREAM_DURABLE_UNIMPLEMENTED_MESSAGE);
  }
}
