/**
 * Capture observation: pure prompt/message/tool parsing, tool-start tracking
 * and the observer that writes through a store sink without touching disk.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it, vi } from "vitest";
import type { CaptureProject } from "../../src/capture-observation.js";
import {
  CAPTURE_TOOL_ERROR_LIMIT,
  CAPTURE_TOOL_STARTS_LIMIT,
  CAPTURE_TOOL_TARGET_LIMIT,
  type CaptureAppendInput,
  type CaptureAppendResult,
  type CaptureObservationConfig,
  CaptureObserver,
  type CaptureObserverContext,
  CaptureToolStartTracker,
  captureAssistantObservation,
  captureToolError,
  captureToolObservation,
  captureToolPath,
  captureToolTarget,
  captureUserObservation,
} from "../../src/capture-observation.js";

function context(overrides: Partial<CaptureObserverContext> = {}): CaptureObserverContext {
  return {
    cwd: "/repo",
    sessionId: "session-1",
    notify: vi.fn(),
    ...overrides,
  };
}

function setup(
  options: {
    readonly result?: CaptureAppendResult;
    readonly append?: () => Promise<CaptureAppendResult>;
    readonly resolveProject?: () => Promise<CaptureProject>;
  } = {},
) {
  const calls: Array<{
    project: CaptureProject;
    sessionId: string;
    input: CaptureAppendInput;
  }> = [];
  const append = vi.fn(
    async (project: CaptureProject, sessionId: string, input: CaptureAppendInput) => {
      calls.push({ project, sessionId, input });
      if (options.append !== undefined) return options.append();
      return options.result ?? ({ ok: true, id: "record-1" } as const);
    },
  );
  const resolveProject = vi.fn(
    options.resolveProject ??
      (async (cwd: string) => ({ projectKey: "project-key", root: "/repo", cwd })),
  );
  const log = vi.fn();
  const observer = new CaptureObserver({
    sink: { append },
    log,
    resolveProject,
  });
  return { observer, append, resolveProject, log, calls };
}

const config: CaptureObservationConfig = {
  projectKey: "manual-key",
  projectAliases: { derived: "manual-key" },
  capture: {
    assistant: true,
    thinking: true,
    toolCalls: { enabled: true, paths: true, failures: true },
  },
};

describe("capture observation parsing", () => {
  it("extracts only explicit path keys and bounds error excerpts", () => {
    expect(captureToolPath({ command: "ls", path: "  /repo/a.ts\nnext " })).toBe("/repo/a.ts next");
    expect(
      captureToolPath({ path: `/${"a".repeat(CAPTURE_TOOL_TARGET_LIMIT + 20)}` })?.length,
    ).toBe(CAPTURE_TOOL_TARGET_LIMIT);
    expect(captureToolTarget({ url: "https://example.test" })).toBe("https://example.test");
    expect(captureToolError({ content: [{ type: "text", text: "x".repeat(700) }] })?.length).toBe(
      CAPTURE_TOOL_ERROR_LIMIT,
    );
    expect(captureToolError({ content: [{ type: "image", data: "zzz" }] })).toBeUndefined();
  });

  it("builds user observations and skips empty or slash prompts", () => {
    expect(captureUserObservation("  please keep pnpm  ")).toEqual({
      kind: "user",
      text: "  please keep pnpm  ",
    });
    expect(captureUserObservation("   ")).toBeUndefined();
    expect(captureUserObservation("/dual-mem status")).toBeUndefined();
  });

  it("builds assistant observations only under the matching switches", () => {
    const message = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "reasoning" },
        { type: "text", text: "answer" },
        { type: "toolCall", id: "x", name: "read", arguments: {} },
        { type: "text", text: "second line" },
      ],
    };
    expect(captureAssistantObservation(message, { assistant: true, thinking: true })).toEqual({
      kind: "assistant",
      text: "answer\nsecond line",
      thinking: "reasoning",
    });
    expect(captureAssistantObservation(message, { assistant: true, thinking: false })).toEqual({
      kind: "assistant",
      text: "answer\nsecond line",
    });
    expect(captureAssistantObservation(message, { assistant: false, thinking: true })).toEqual({
      kind: "assistant",
      thinking: "reasoning",
    });
    expect(captureAssistantObservation(message, undefined)).toBeUndefined();
    expect(
      captureAssistantObservation({ role: "user", content: [] }, config.capture),
    ).toBeUndefined();
    expect(
      captureAssistantObservation({ role: "assistant", content: [] }, config.capture),
    ).toBeUndefined();
  });

  it("applies tool-call switches with path and error rules", () => {
    const enabled = { enabled: true, paths: true, failures: true };
    expect(
      captureToolObservation({
        toolName: "read",
        path: "/repo/a.ts",
        switches: enabled,
      }),
    ).toEqual({
      kind: "tool",
      tool: { name: "read", outcome: "ok", path: "/repo/a.ts" },
    });
    expect(
      captureToolObservation({
        toolName: "bash",
        switches: enabled,
      }),
    ).toBeUndefined();
    expect(
      captureToolObservation({
        toolName: "bash",
        switches: { enabled: false, paths: true, failures: true },
      }),
    ).toBeUndefined();
    expect(
      captureToolObservation({
        toolName: "read",
        path: "/repo/a.ts",
        result: { content: [{ type: "text", text: "ENOENT" }] },
        isError: true,
        switches: { enabled: true, paths: false, failures: true },
      }),
    ).toEqual({
      kind: "tool",
      tool: { name: "read", outcome: "failed", error: "ENOENT" },
    });
    expect(
      captureToolObservation({
        toolName: "read",
        path: "/repo/a.ts",
        isError: true,
        switches: { enabled: true, paths: true, failures: false },
      }),
    ).toBeUndefined();
    expect(
      captureToolObservation({
        toolName: "dual_mem_read",
        path: "/repo/a.ts",
        switches: enabled,
      }),
    ).toBeUndefined();
  });

  it("tracks bounded tool starts and skips plugin tools", () => {
    const tracker = new CaptureToolStartTracker();
    tracker.observeStart("call-1", "dual_mem_read", { path: "/repo/plugin.ts" });
    expect(tracker.size).toBe(0);
    tracker.observeStart("call-2", "read", { file_path: "/repo/a.ts" });
    expect(tracker.take("call-2", "fallback")).toEqual({
      toolName: "read",
      path: "/repo/a.ts",
    });
    expect(tracker.take("missing", "fallback")).toEqual({ toolName: "fallback" });
    for (let index = 0; index < CAPTURE_TOOL_STARTS_LIMIT + 2; index += 1) {
      tracker.observeStart(`bounded-${index}`, "read", { path: `/repo/${index}.ts` });
    }
    expect(tracker.size).toBe(CAPTURE_TOOL_STARTS_LIMIT);
    expect(tracker.take("bounded-0", "fallback")).toEqual({ toolName: "fallback" });
    tracker.clear();
    expect(tracker.size).toBe(0);
  });
});

describe("capture observer", () => {
  it("records user prompts through the sink with resolved project options", async () => {
    const { observer, append, resolveProject, log, calls } = setup();
    const ctx = context();
    await observer.observeUserPrompt(ctx, config, "keep pnpm");
    expect(resolveProject).toHaveBeenCalledWith("/repo", {
      projectKey: "manual-key",
      aliases: { derived: "manual-key" },
    });
    expect(append).toHaveBeenCalledWith(
      { projectKey: "project-key", root: "/repo", cwd: "/repo" },
      "session-1",
      { kind: "user", text: "keep pnpm" },
    );
    expect(log).toHaveBeenCalledWith("capture", "append", { kind: "user", ok: true });
    expect(calls).toHaveLength(1);
  });

  it("skips empty and slash prompts without touching the sink", async () => {
    const { observer, append } = setup();
    const ctx = context();
    await observer.observeUserPrompt(ctx, config, "   ");
    await observer.observeUserPrompt(ctx, config, "/dual-mem status");
    expect(append).not.toHaveBeenCalled();
  });

  it("records assistant messages and tool calls from the tracked start", async () => {
    const { observer, append, log } = setup();
    const ctx = context();
    await observer.observeAssistantMessage(ctx, config, {
      role: "assistant",
      content: [{ type: "text", text: "answer" }],
    });
    expect(append).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectKey: "project-key" }),
      "session-1",
      { kind: "assistant", text: "answer" },
    );

    observer.observeToolStart("call-1", "read", { file_path: "/repo/a.ts" });
    await observer.observeToolEnd(ctx, () => config, {
      toolCallId: "call-1",
      toolName: "read",
      isError: false,
      result: { content: [] },
    });
    expect(append).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectKey: "project-key" }),
      "session-1",
      { kind: "tool", tool: { name: "read", outcome: "ok", path: "/repo/a.ts" } },
    );
    expect(log).toHaveBeenCalledWith("capture", "append", { kind: "assistant", ok: true });
  });

  it("logs failed tool calls even when capture switches disable recording", async () => {
    const { observer, append, log } = setup();
    const ctx = context();
    observer.observeToolStart("call-1", "bash", { command: "false" });
    await observer.observeToolEnd(ctx, () => ({ capture: { toolCalls: { enabled: false } } }), {
      toolCallId: "call-1",
      toolName: "bash",
      isError: true,
      result: { content: [{ type: "text", text: "boom" }] },
    });
    expect(append).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("tools", "tool_error", {
      tool: "bash",
      outcome: "failed",
      hasPath: false,
    });
  });

  it("warns once per session for skipped captures and resets on resetSession", async () => {
    const { observer } = setup({ result: { ok: false, reason: "injection", rule: "role-marker" } });
    const notify = vi.fn();
    const ctx = context({ notify });
    await observer.observeUserPrompt(ctx, config, "one");
    await observer.observeUserPrompt(ctx, config, "two");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      "[pi-dual-mem] Capture skipped: injection (role-marker)",
      "warning",
    );
    observer.resetSession();
    await observer.observeUserPrompt(ctx, config, "three");
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("warns once per session for exceptions and logs the failure", async () => {
    const { observer, log } = setup({
      append: async () => {
        throw new Error("disk unavailable");
      },
    });
    const notify = vi.fn();
    const ctx = context({ notify });
    await observer.observeUserPrompt(ctx, config, "one");
    await observer.observeUserPrompt(ctx, config, "two");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      "[pi-dual-mem] Capture failed: disk unavailable",
      "warning",
    );
    expect(log).toHaveBeenCalledWith("capture", "append", {
      kind: "user",
      ok: false,
      reason: "exception",
    });
  });

  it("does not warn for empty or duplicate skips", async () => {
    const { observer } = setup({ result: { ok: false, reason: "duplicate" } });
    const notify = vi.fn();
    const ctx = context({ notify });
    await observer.observeUserPrompt(ctx, config, "one");
    expect(notify).not.toHaveBeenCalled();
  });
});
