/**
 * Shared dream tool execution support: result shaping, the per-run result
 * budget, the group base class and the field readers shared by tool groups.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { findUnsafeContent } from "../content-safety.js";
import { DREAM_MAX_REASON_CHARS, DREAM_PROPOSAL_TOOL_NAMES } from "../dream-prompt.js";
import {
  DREAM_MAX_WORK_MODE_COMPLAINT_CHARS,
  DREAM_MAX_WORK_MODE_COMPLAINTS,
} from "../dream-run.js";
import type { DreamRunInput } from "../dream-validation.js";
import type { DreamToolboxContext, DreamToolRunState } from "./tool-state.js";

export interface ToolExecuteOptions {
  readonly budgeted?: boolean;
  readonly chargeArgs?: boolean;
  readonly accountResult?: boolean;
}

export const PROPOSAL_TOOL_OPTIONS = {
  budgeted: false,
  chargeArgs: true,
  accountResult: true,
} as const;

export function consumeResultBudget(run: DreamToolRunState, text: string): string {
  if (text.length <= run.remainingChars) {
    run.remainingChars -= text.length;
    return text;
  }
  const shown = Math.max(0, run.remainingChars);
  run.remainingChars = 0;
  const notice = `\n...[truncated: showed ${shown} of ${text.length} characters; tool-result budget exhausted. Stop investigating; stage proposals or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with the evidence you have.]`;
  if (shown === 0) {
    return `Dream tool-result budget exhausted before this result could be shown. Stop investigating; stage proposals or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with the evidence you have.`;
  }
  return `${text.slice(0, shown)}${notice}`;
}
export type TextToolResult = ToolExecutionResult & { readonly isError?: boolean };

export function textResult(
  text: string,
  isError = false,
  control?: ToolExecutionResult["control"],
): TextToolResult {
  return {
    output: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
    ...(control === undefined ? {} : { control }),
  };
}

export abstract class DreamToolboxGroup {
  protected readonly context: DreamToolboxContext;

  constructor(context: DreamToolboxContext) {
    this.context = context;
  }

  protected get input(): DreamRunInput {
    return this.context.input;
  }

  protected execute(
    run: DreamToolRunState,
    args: Record<string, unknown>,
    options: ToolExecuteOptions,
    handler: () => string | ToolExecutionResult | Promise<string | ToolExecutionResult>,
  ): Promise<ToolExecutionResult> {
    return runWithBudget(run, args, options, handler);
  }
}

function resultText(result: string | ToolExecutionResult): { text: string; isError: boolean } {
  if (typeof result === "string") return { text: result, isError: false };
  const blocks = Array.isArray(result.output) ? result.output : [];
  const text = blocks
    .map((block) =>
      typeof block === "object" && block !== null && block.type === "text"
        ? String((block as { text?: unknown }).text ?? "")
        : "",
    )
    .join("\n");
  return { text, isError: (result as TextToolResult).isError === true };
}

function runWithBudget(
  run: DreamToolRunState,
  args: Record<string, unknown>,
  options: ToolExecuteOptions,
  handler: () => string | ToolExecutionResult | Promise<string | ToolExecutionResult>,
): Promise<ToolExecutionResult> {
  const budgeted = options.budgeted !== false;
  const chargeArgs = options.chargeArgs === true;
  const accountResult = options.accountResult === true;
  if (chargeArgs) {
    const serialized = JSON.stringify(args) ?? "";
    if (serialized.length > 0) {
      run.remainingChars = Math.max(0, run.remainingChars - serialized.length);
    }
  }
  if (budgeted && run.remainingChars <= 0) {
    return Promise.resolve(
      textResult(
        `Dream tool-result budget exhausted. Stop investigating; stage proposals with the proposal tools or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with the evidence you have.`,
      ),
    );
  }
  return (async () => {
    try {
      const result = await handler();
      const { text, isError } = resultText(result);
      const control =
        typeof result === "object" && result !== null && "control" in result
          ? result.control
          : undefined;
      if (budgeted) return textResult(consumeResultBudget(run, text), isError, control);
      if (accountResult) run.remainingChars = Math.max(0, run.remainingChars - text.length);
      return textResult(text, isError, control);
    } catch (error) {
      const failure = `Dream tool failed: ${error instanceof Error ? error.message : String(error)}`;
      if (budgeted) return textResult(consumeResultBudget(run, failure), true);
      if (accountResult) run.remainingChars = Math.max(0, run.remainingChars - failure.length);
      return textResult(failure, true);
    }
  })();
}

export function isErrorBox(value: unknown): value is { error: string } {
  return typeof value === "object" && value !== null && "error" in value;
}

export function requireTrimmedArg(value: unknown, label: string): string | { error: string } {
  if (typeof value !== "string" || value.trim() === "") {
    return { error: `${label} must be a non-empty string.` };
  }
  return value.trim();
}

export function requireRawArg(value: unknown, label: string): string | { error: string } {
  if (typeof value !== "string" || value.trim() === "") {
    return { error: `${label} must be a non-empty string.` };
  }
  return value;
}

export function optionalReasonArg(
  value: unknown,
  label: string,
): string | undefined | { error: string } {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return { error: `${label} reason must be a string when present.` };
  const reason = value.trim();
  if (reason === "") return undefined;
  if (reason.length > DREAM_MAX_REASON_CHARS) {
    return { error: `${label} reason must be <=${DREAM_MAX_REASON_CHARS} characters.` };
  }
  return reason;
}

export function optionalBundleArg(value: unknown): string | undefined | { error: string } {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return { error: "bundle must be a string when present." };
  const bundle = value.trim();
  if (bundle === "") return undefined;
  if (bundle.length > 80 || /[\r\n]/.test(bundle)) {
    return { error: "bundle must be a single-line name of at most 80 characters." };
  }
  return bundle;
}

export function optionalSummaryArg(value: unknown): string | undefined | { error: string } {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return { error: "summary must be a string when present." };
  const summary = value.trim();
  if (summary === "") return { error: "summary must be non-empty when provided." };
  if (summary.length > 500) return { error: "summary must be <=500 characters." };
  return summary;
}
export function parseWorkModeComplaints(value: unknown): readonly string[] | { error: string } {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    return { error: "workModeComplaints must be an array of strings when present." };
  if (value.length > DREAM_MAX_WORK_MODE_COMPLAINTS) {
    return {
      error: `workModeComplaints must contain at most ${DREAM_MAX_WORK_MODE_COMPLAINTS} items.`,
    };
  }
  const complaints: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return { error: "workModeComplaints must contain only strings." };
    const text = item.replace(/\s+/g, " ").trim();
    if (text === "") return { error: "workModeComplaints items must be non-empty." };
    if (text.length > DREAM_MAX_WORK_MODE_COMPLAINT_CHARS) {
      return {
        error: `workModeComplaints items must be <=${DREAM_MAX_WORK_MODE_COMPLAINT_CHARS} characters.`,
      };
    }
    const unsafe = findUnsafeContent("workModeComplaints", text);
    if (unsafe !== undefined) return { error: unsafe };
    if (!complaints.includes(text)) complaints.push(text);
  }
  return complaints;
}
