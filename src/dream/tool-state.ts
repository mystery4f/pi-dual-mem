/**
 * Per-run dream tool state and lifecycle: active input, staged proposal groups,
 * cumulative result budget and finish result, plus the context toolbox groups
 * share.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { BundleOperationInput, ProposalBundle } from "../bundle-store.js";
import { createDocumentationCache, type DocumentationCache } from "../documentation-duplicates.js";
import { DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS } from "../dream-journal.js";
import type { DreamProposalService } from "../dream-proposals.js";
import type { DreamRunInput } from "../dream-validation.js";

/** Cumulative character budget for read-only tool results in one dream run. */
export const DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS = 32_000;
export const MIN_DREAM_TOOL_RESULT_BUDGET_CHARS = 2_000;
export const MAX_DREAM_TOOL_RESULT_BUDGET_CHARS = 64_000;

/**
 * Estimate a safe cumulative tool-result budget from the model context window.
 * Prompt size is intentionally counted as characters, matching the conservative
 * context-window check in dream.ts, so small-window models never overflow.
 */
export function computeDreamToolResultBudget(contextWindow?: number, promptChars = 0): number {
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS;
  }
  const availableTokens = contextWindow - promptChars - DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS;
  if (!Number.isFinite(availableTokens)) return DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS;
  const availableChars = Math.floor(Math.max(0, availableTokens) * 4);
  return Math.max(
    MIN_DREAM_TOOL_RESULT_BUDGET_CHARS,
    Math.min(MAX_DREAM_TOOL_RESULT_BUDGET_CHARS, availableChars),
  );
}

export interface StagedProposalGroup {
  readonly key: string;
  summary: string;
  reason?: string;
  readonly operations: BundleOperationInput[];
}

interface FinishedDreamRun {
  readonly report: string;
  readonly bundles: readonly ProposalBundle[];
  readonly workModeComplaints: readonly string[];
}

/** Per-run mutable tool state: staged proposal bundles, result budget and finish result. */
export interface DreamToolRunState {
  readonly input: DreamRunInput;
  readonly groups: Map<string, StagedProposalGroup>;
  readonly groupOrder: string[];
  readonly documentationCache: DocumentationCache;
  nextGroupNumber: number;
  remainingChars: number;
  finished?: FinishedDreamRun;
}

/** Mutable per-run view the tools read; set before each dream executor run. */
export interface DreamToolState {
  current?: DreamRunInput;
  proposals?: DreamProposalService;
  toolResultBudgetChars?: number;
  run?: DreamToolRunState;
}

/**
 * Immutable session context for one dream run: the project directory, the
 * library/capture/candidate store snapshots and configured limits (in
 * `input`), plus the pending-bundle backend. Per-run mutable state (staged
 * proposal groups, result budget and finish result) is passed explicitly to
 * every toolbox method as {@link DreamToolRunState}.
 */
export interface DreamToolboxContext {
  readonly input: DreamRunInput;
  readonly proposals?: DreamProposalService;
}

/** Set the active dream run and reset per-run tool state before the agent starts. */
export function beginDreamToolRun(
  state: DreamToolState,
  input: DreamRunInput,
  toolResultBudgetChars = DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS,
): void {
  state.current = input;
  state.toolResultBudgetChars = toolResultBudgetChars;
  state.run = undefined;
}

/** Return the finished report/bundles once, when dream_finish_dream succeeded. */
export function getFinishedDreamResult(
  state: DreamToolState,
  input: DreamRunInput,
):
  | {
      readonly report: string;
      readonly proposalBundles: readonly ProposalBundle[];
      readonly workModeComplaints?: readonly string[];
    }
  | undefined {
  const run = state.run;
  if (run === undefined || run.input !== input || run.finished === undefined) return undefined;
  return {
    report: run.finished.report,
    proposalBundles: run.finished.bundles,
    ...(run.finished.workModeComplaints.length === 0
      ? {}
      : { workModeComplaints: run.finished.workModeComplaints }),
  };
}

/** Return staged proposal bundle keys when the run is still open with unpersisted groups. */
export function getStagedDreamProposalKeys(
  state: DreamToolState,
  input: DreamRunInput,
): readonly string[] {
  const run = state.run;
  if (run === undefined || run.input !== input || run.finished !== undefined) return [];
  return [...run.groupOrder];
}

/** Create fresh per-run mutable state with the given cumulative result budget. */
export function createDreamToolRunState(
  input: DreamRunInput,
  toolResultBudgetChars = DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS,
): DreamToolRunState {
  return {
    input,
    groups: new Map(),
    groupOrder: [],
    documentationCache: createDocumentationCache(),
    nextGroupNumber: 1,
    remainingChars: toolResultBudgetChars,
  };
}

/** Active run context plus the per-run state the toolbox methods mutate explicitly. */
export interface DreamToolInvocation {
  readonly input: DreamRunInput;
  readonly run: DreamToolRunState;
}

/** Resolve the active dream run and lazily create its per-run state. */
export function resolveDreamToolInvocation(state: DreamToolState): DreamToolInvocation | undefined {
  const input = state.current;
  if (input === undefined) return undefined;
  if (state.run !== undefined && state.run.input === input) return { input, run: state.run };
  const run = createDreamToolRunState(
    input,
    state.toolResultBudgetChars ?? DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS,
  );
  state.run = run;
  return { input, run };
}
