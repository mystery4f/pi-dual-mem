/**
 * Capture observation: the pure parsing and project resolution that turn a pi
 * user prompt, assistant message or tool call into one T0 observation, plus
 * the observer that appends those observations through a small store interface.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import {
  type ProjectKeyOptions,
  resolveProjectIdentity,
  resolveProjectKey,
} from "./project-key.js";
import { redactSecrets } from "./quarantine.js";

export const CAPTURE_TOOL_TARGET_LIMIT = 240;
export const CAPTURE_TOOL_ERROR_LIMIT = 400;
export const CAPTURE_TOOL_STARTS_LIMIT = 2048;

/**
 * One tool observation. New records carry `path` and/or `error`; `target` is the
 * pre-ADR-0034 field and stays readable on legacy records only.
 */
export interface CaptureTool {
  readonly name: string;
  readonly outcome: "ok" | "failed";
  readonly path?: string;
  readonly error?: string;
  readonly target?: string;
}

export interface CaptureProject {
  readonly projectKey: string;
  readonly root: string;
  readonly cwd: string;
}

export type CaptureAppendInput =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "tool"; readonly tool: CaptureTool }
  | {
      readonly kind: "assistant";
      readonly text?: string;
      readonly thinking?: string;
    };

export type CaptureAppendResult =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly reason: "empty" | "duplicate" | "injection" | "limit" | "error";
      readonly rule?: string;
      readonly message?: string;
    };

/** Minimal store contract the observer writes through; `CaptureStore` satisfies it. */
export interface CaptureObservationSink {
  append(
    project: CaptureProject,
    sessionId: string,
    input: CaptureAppendInput,
  ): Promise<CaptureAppendResult>;
}

export interface CaptureToolCallsSwitches {
  readonly enabled?: boolean;
  readonly paths?: boolean;
  readonly failures?: boolean;
}

export interface CaptureObservationSwitches {
  readonly assistant?: boolean;
  readonly thinking?: boolean;
  readonly toolCalls?: CaptureToolCallsSwitches;
}

export interface CaptureObservationConfig {
  readonly projectKey?: string | undefined;
  readonly projectAliases?: Readonly<Record<string, string>> | undefined;
  readonly capture?: CaptureObservationSwitches | undefined;
}

export interface CaptureObserverContext {
  readonly cwd: string;
  readonly sessionId: string;
  readonly notify: (message: string, type: "warning") => void;
}

export interface CaptureObserverDebug {
  log(module: "capture" | "tools", event: string, data: Record<string, unknown>): void;
}

export interface CaptureObserverOptions {
  readonly sink: CaptureObservationSink;
  readonly log?: CaptureObserverDebug["log"];
  readonly resolveProject?: typeof resolveCaptureProject;
}

export interface CaptureAssistantMessage {
  readonly role?: string;
  readonly content: readonly unknown[];
}

export interface CaptureToolStart {
  readonly toolName: string;
  readonly path?: string;
}

export interface CaptureToolEndEvent {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly isError?: boolean;
  readonly result?: unknown;
}

const identityCache = new Map<string, Promise<{ root: string; derivedKey: string }>>();

/** Resolve the active project bucket for a cwd with config overrides. */
export async function resolveCaptureProject(
  cwd: string,
  options: ProjectKeyOptions = {},
): Promise<CaptureProject> {
  let pending = identityCache.get(cwd);
  if (pending === undefined) {
    pending = resolveProjectIdentity(cwd).then((identity) => ({
      root: identity.root,
      derivedKey: identity.key,
    }));
    identityCache.set(cwd, pending);
  }
  const identity = await pending;
  return {
    projectKey: resolveProjectKey(identity.derivedKey, options),
    root: identity.root,
    cwd,
  };
}

/** Clear cached git identities; tests and cwd switches use this. */
export function clearCaptureProjectCache(): void {
  identityCache.clear();
}

/** Collapse whitespace to one trimmed line. */
export function captureOneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Single-line, secret-redacted text capped at `limit` characters (ellipsis included). */
function boundedOneLine(value: string, limit: number): string {
  const redacted = captureOneLine(redactSecrets(value));
  return redacted.length > limit ? `${redacted.slice(0, limit - 3)}...` : redacted;
}

/** Sanitize an optional tool field the same way as paths: one redacted line, capped. */
export function sanitizeCaptureToolField(
  value: string | undefined,
  limit: number,
): string | undefined {
  if (value === undefined) return undefined;
  const sanitized = boundedOneLine(value, limit);
  return sanitized === "" ? undefined : sanitized;
}

/** Explicit path keys, in priority order; every other argument key is ignored. */
const TOOL_PATH_KEYS = ["file_path", "path", "notebook_path", "filePath"] as const;

/**
 * Extract the first non-empty explicit path from tool args, trimmed to one
 * redacted line capped at the 240-character tool limit. Commands, patterns,
 * queries, URLs and other argument values are never returned.
 */
export function captureToolPath(args: unknown): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of TOOL_PATH_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      const path = boundedOneLine(value, CAPTURE_TOOL_TARGET_LIMIT);
      if (path !== "") return path;
    }
  }
  return undefined;
}

/**
 * Read a legacy tool target from tool args (pre-ADR-0034 records). Kept so old
 * callers and tests still describe the historical shape; new capture never
 * writes it.
 */
export function captureToolTarget(args: unknown): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of [
    ...TOOL_PATH_KEYS,
    "command",
    "pattern",
    "query",
    "url",
    "uri",
    "target",
    "name",
  ]) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      return boundedOneLine(value, CAPTURE_TOOL_TARGET_LIMIT);
    }
  }
  return undefined;
}

/** Best-effort one-line error excerpt from a failed tool result, capped at 400 characters. */
export function captureToolError(result: unknown): string | undefined {
  const text = toolResultText(result);
  if (text === undefined) return undefined;
  const excerpt = boundedOneLine(text, CAPTURE_TOOL_ERROR_LIMIT);
  return excerpt === "" ? undefined : excerpt;
}

/** Join the text content of a tool result; images and structured details are ignored. */
function toolResultText(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  if (result === null || typeof result !== "object") return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (block === null || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    if (entry.type === "text" && typeof entry.text === "string") parts.push(entry.text);
  }
  if (parts.length === 0) return undefined;
  return parts.join("\n");
}

/** Build the user observation from a prompt, or undefined for empty and slash input. */
export function captureUserObservation(prompt: string): CaptureAppendInput | undefined {
  const trimmed = prompt.trim();
  if (trimmed === "" || trimmed.startsWith("/")) return undefined;
  return { kind: "user", text: prompt };
}

/** Build the assistant observation from a message and the capture switches. */
export function captureAssistantObservation(
  message: unknown,
  switches: CaptureObservationSwitches | undefined,
): CaptureAppendInput | undefined {
  if (message === null || typeof message !== "object") return undefined;
  const record = message as { readonly role?: unknown; readonly content?: unknown };
  if (record.role !== "assistant") return undefined;
  if (!Array.isArray(record.content)) return undefined;
  if (switches?.assistant !== true && switches?.thinking !== true) return undefined;
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  for (const block of record.content) {
    if (block === null || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    if (entry.type === "text" && switches?.assistant === true && typeof entry.text === "string") {
      textParts.push(entry.text);
    } else if (
      entry.type === "thinking" &&
      switches?.thinking === true &&
      typeof entry.thinking === "string"
    ) {
      thinkingParts.push(entry.thinking);
    }
  }
  const text = textParts.join("\n");
  const thinking = thinkingParts.join("\n");
  if (text.trim() === "" && thinking.trim() === "") return undefined;
  return {
    kind: "assistant",
    ...(text.trim() !== "" ? { text } : {}),
    ...(thinking.trim() !== "" ? { thinking } : {}),
  };
}

/** Build the tool observation from a finished call and the tool-call switches. */
export function captureToolObservation(input: {
  readonly toolName: string;
  readonly path?: string | undefined;
  readonly result?: unknown;
  readonly isError?: boolean;
  readonly switches: CaptureToolCallsSwitches | undefined;
}): CaptureAppendInput | undefined {
  if (input.toolName.startsWith("dual_mem_")) return undefined;
  const switches = input.switches;
  if (switches?.enabled !== true) return undefined;
  const failed = input.isError === true;
  if (failed ? switches.failures !== true : switches.paths !== true) return undefined;
  // A path is written only under paths=true: successful records always have
  // one, failed records only when the call supplied one.
  const path = switches.paths === true ? input.path : undefined;
  if (!failed && path === undefined) return undefined;
  const error = failed ? captureToolError(input.result) : undefined;
  return {
    kind: "tool",
    tool: {
      name: input.toolName,
      outcome: failed ? "failed" : "ok",
      ...(path === undefined ? {} : { path }),
      ...(error === undefined ? {} : { error }),
    },
  };
}

/** Bounded tracker of in-flight tool starts so one call never keeps its args. */
export class CaptureToolStartTracker {
  private readonly starts = new Map<string, CaptureToolStart>();

  observeStart(toolCallId: string, toolName: string, args: unknown): void {
    if (toolName.startsWith("dual_mem_")) return;
    const path = captureToolPath(args);
    if (this.starts.size >= CAPTURE_TOOL_STARTS_LIMIT) {
      const oldest = this.starts.keys().next().value;
      if (oldest !== undefined) this.starts.delete(oldest);
    }
    this.starts.set(toolCallId, {
      toolName,
      ...(path === undefined ? {} : { path }),
    });
  }

  take(toolCallId: string, fallbackToolName: string): CaptureToolStart {
    const started = this.starts.get(toolCallId);
    this.starts.delete(toolCallId);
    return {
      toolName: started?.toolName ?? fallbackToolName,
      ...(started?.path === undefined ? {} : { path: started.path }),
    };
  }

  clear(): void {
    this.starts.clear();
  }

  get size(): number {
    return this.starts.size;
  }
}

/**
 * Persistent capture entry point: owns the one-warning-per-session state, the
 * in-flight tool-call tracker and the append calls through the sink.
 */
export class CaptureObserver {
  private readonly sink: CaptureObservationSink;
  private readonly log: CaptureObserverDebug["log"];
  private readonly resolveProject: typeof resolveCaptureProject;
  private readonly toolStarts = new CaptureToolStartTracker();
  private warningShown = false;

  constructor(options: CaptureObserverOptions) {
    this.sink = options.sink;
    this.log = options.log ?? (() => undefined);
    this.resolveProject = options.resolveProject ?? resolveCaptureProject;
  }

  /** Reset per-session state after a new session starts or the tree switches branches. */
  resetSession(): void {
    this.warningShown = false;
    this.toolStarts.clear();
  }

  observeToolStart(toolCallId: string, toolName: string, args: unknown): void {
    this.toolStarts.observeStart(toolCallId, toolName, args);
  }

  async observeUserPrompt(
    ctx: CaptureObserverContext,
    config: CaptureObservationConfig,
    prompt: string,
  ): Promise<void> {
    const input = captureUserObservation(prompt);
    if (input === undefined) return;
    await this.record(ctx, config, input);
  }

  async observeAssistantMessage(
    ctx: CaptureObserverContext,
    config: CaptureObservationConfig,
    message: unknown,
  ): Promise<void> {
    const input = captureAssistantObservation(message, config.capture);
    if (input === undefined) return;
    await this.record(ctx, config, input);
  }

  async observeToolEnd(
    ctx: CaptureObserverContext,
    config: () => CaptureObservationConfig,
    event: CaptureToolEndEvent,
  ): Promise<void> {
    const started = this.toolStarts.take(event.toolCallId, event.toolName);
    if (started.toolName.startsWith("dual_mem_")) return;
    const active = config();
    if (event.isError === true) {
      this.log("tools", "tool_error", {
        tool: started.toolName,
        outcome: "failed",
        hasPath: started.path !== undefined,
      });
    }
    const input = captureToolObservation({
      toolName: started.toolName,
      ...(started.path === undefined ? {} : { path: started.path }),
      ...(event.result === undefined ? {} : { result: event.result }),
      ...(event.isError === undefined ? {} : { isError: event.isError }),
      switches: active.capture?.toolCalls,
    });
    if (input === undefined) return;
    await this.record(ctx, active, input);
  }

  private async record(
    ctx: CaptureObserverContext,
    active: CaptureObservationConfig,
    input: CaptureAppendInput,
  ): Promise<void> {
    try {
      const project = await this.resolveProject(ctx.cwd, {
        projectKey: active.projectKey,
        aliases: active.projectAliases,
      });
      const result = await this.sink.append(project, ctx.sessionId, input);
      this.log("capture", "append", {
        kind: input.kind,
        ok: result.ok,
        ...(result.ok ? {} : { reason: result.reason }),
      });
      if (
        !result.ok &&
        result.reason !== "empty" &&
        result.reason !== "duplicate" &&
        !this.warningShown
      ) {
        this.warningShown = true;
        const detail =
          result.rule !== undefined
            ? ` (${result.rule})`
            : result.message !== undefined
              ? `: ${result.message}`
              : "";
        ctx.notify(`[pi-dual-mem] Capture skipped: ${result.reason}${detail}`, "warning");
      }
    } catch (error) {
      if (this.warningShown) return;
      this.log("capture", "append", { kind: input.kind, ok: false, reason: "exception" });
      this.warningShown = true;
      ctx.notify(
        `[pi-dual-mem] Capture failed: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
    }
  }
}
