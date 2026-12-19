/**
 * Session-end dream integration: settled agents debounce into one dream,
 * unchanged sessions make no model call, candidates stay pending, and
 * overlapping sessions skip via the existing dream lock.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { SessionEndDreamStateStore } from "../../src/dream-session-end.js";
import piDualMemExtension, { type ExtensionOptions } from "../../src/index.js";
import { ProvisionalStore } from "../../src/provisional-store.js";
import { seedUserConfig } from "../support/config.js";
import { fakeDreamRuntimeOpener } from "../support/dream-runtime.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const roots: string[] = [];
const PROJECT_KEY = "session-end-int";

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

type DreamRuntimeStub = () => {
  complete(prompt: string, signal?: AbortSignal): Promise<string>;
};

function sessionEndOptions(
  agentDir: string,
  cwd: string,
  createDreamRuntime: DreamRuntimeStub,
): ExtensionOptions {
  return {
    agentDir,
    cwd,
    openDreamRuntime: fakeDreamRuntimeOpener((prompt, signal) =>
      createDreamRuntime().complete(prompt, signal),
    ),
    sessionEndDebounceMs: 5,
    sessionEndMinIntervalMs: 0,
    now: () => new Date(2026, 11, 17, 12, 0, 0),
  };
}

async function setup(
  createDreamRuntime: DreamRuntimeStub,
  extraConfig: Record<string, unknown> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-session-end-int-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    project: { key: PROJECT_KEY },
    dream: {
      model: { provider: "test", id: "dream-1" },
      sessionEnd: { enabled: true },
    },
    ...extraConfig,
  });
  const fake = createFakePi();
  piDualMemExtension(fake.api, sessionEndOptions(agentDir, root, createDreamRuntime));
  const ctx = createFakeContext({ cwd: root, sessionId: "session-end-session" });
  return { root, dataDir, agentDir, fake, ctx };
}

async function upsertEntry(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  name: string,
): Promise<void> {
  const upsert = fake.tools.get("dual_mem_upsert");
  const result = await upsert?.execute(
    "upsert-call",
    {
      scope: "global",
      category: "convention",
      name,
      description: `${name} description`,
      content: `${name} body`,
    },
    undefined,
    undefined,
    ctx,
  );
  if (result?.isError === true) throw new Error(`upsert failed: ${JSON.stringify(result.details)}`);
}

async function waitForState(
  dataDir: string,
  predicate: (state: Awaited<ReturnType<SessionEndDreamStateStore["load"]>>) => boolean,
) {
  const store = new SessionEndDreamStateStore(dataDir);
  const deadline = Date.now() + 15_000;
  let lastState = await store.load(PROJECT_KEY);
  while (Date.now() < deadline) {
    if (lastState !== undefined && predicate(lastState)) return lastState;
    await new Promise((resolve) => setTimeout(resolve, 20));
    lastState = await store.load(PROJECT_KEY);
  }
  if (lastState !== undefined && predicate(lastState)) return lastState;
  throw new Error(`session-end dream did not finish; last state: ${JSON.stringify(lastState)}`);
}

describe("session-end dream integration", () => {
  it("makes no model call when a settled session has no conversation changes", async () => {
    let prompts = 0;
    const { dataDir, fake, ctx } = await setup(() => ({
      async complete() {
        prompts += 1;
        return JSON.stringify({ report: "unexpected", candidates: [] });
      },
    }));
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    const baseline = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
    expect(baseline?.lastActivityKey).toBeDefined();
    await fake.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(prompts).toBe(0);
    const state = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
    expect(state?.lastAttemptAt).toBeUndefined();
    await fake.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
  });

  it("does not trigger on memory entry changes without conversation captures", async () => {
    let prompts = 0;
    const { dataDir, fake, ctx } = await setup(() => ({
      async complete() {
        prompts += 1;
        return JSON.stringify({ report: "unexpected", candidates: [] });
      },
    }));
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await upsertEntry(fake, ctx, "session-entry-only");
    await fake.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(prompts).toBe(0);
    expect(
      (await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY))?.lastAttemptAt,
    ).toBeUndefined();
    await fake.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
  });

  it("does not trigger on tool capture records alone", async () => {
    let prompts = 0;
    const { dataDir, fake, ctx } = await setup(
      () => ({
        async complete() {
          prompts += 1;
          return JSON.stringify({ report: "unexpected", candidates: [] });
        },
      }),
      { capture: { toolCalls: { enabled: true, paths: true, failures: true } } },
    );
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await fake.emit(
      "tool_execution_start",
      {
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "read",
        args: { file_path: "/repo/a.ts" },
      },
      ctx,
    );
    await fake.emit(
      "tool_execution_end",
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName: "read",
        isError: false,
        result: { content: [], details: undefined },
      },
      ctx,
    );
    const captures = await new CaptureStore(dataDir).readHistory(PROJECT_KEY);
    expect(captures.records.filter((item) => item.kind === "tool")).toHaveLength(1);
    await fake.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(prompts).toBe(0);
    expect(
      (await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY))?.lastAttemptAt,
    ).toBeUndefined();
    await fake.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
  });

  it("runs once after a memory change, writes a report and leaves the candidate pending", async () => {
    let prompts = 0;
    const { dataDir, fake, ctx } = await setup(() => ({
      async complete() {
        prompts += 1;
        return JSON.stringify({
          report: "Session-end report from the test provider.",
          candidates: [
            {
              action: "upsert",
              scope: "global",
              category: "convention",
              name: "dream-session-candidate",
              description: "candidate from session end",
              content: "Keep this candidate pending until confirmed.",
              reason: "session-end test",
            },
          ],
        });
      },
    }));
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "session-entry prompt" },
      ctx,
    );
    await fake.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
    const state = await waitForState(
      dataDir,
      (candidate) => candidate?.lastSuccessAt !== undefined,
    );
    expect(prompts).toBe(1);
    expect(state.lastReportPath).toContain("dreams");
    if (state.lastReportPath !== undefined) {
      expect(await readFile(state.lastReportPath, "utf8")).toContain(
        "Session-end report from the test provider.",
      );
    }
    const pending = await new ProvisionalStore(dataDir).listActive(PROJECT_KEY);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      name: "dream-session-candidate",
      status: "pending",
    });
    await fake.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
  });

  it("cancels a pending debounce on session_shutdown", async () => {
    let prompts = 0;
    const { fake, ctx } = await setup(() => ({
      async complete() {
        prompts += 1;
        return JSON.stringify({ report: "unexpected", candidates: [] });
      },
    }));
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "shutdown prompt" },
      ctx,
    );
    await fake.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
    await fake.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(prompts).toBe(0);
  });

  it("does not run two dreams concurrently across overlapping sessions", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-session-end-overlap-"));
    roots.push(root);
    const dataDir = join(root, "data");
    const { agentDir } = await seedUserConfig(root, {
      dataDir,
      project: { key: PROJECT_KEY },
      dream: {
        model: { provider: "test", id: "dream-1" },
        sessionEnd: { enabled: true },
      },
    });
    let promptsA = 0;
    let promptsB = 0;
    let releaseA!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fakeA = createFakePi();
    piDualMemExtension(
      fakeA.api,
      sessionEndOptions(agentDir, root, () => ({
        async complete() {
          promptsA += 1;
          markStarted();
          await gate;
          return JSON.stringify({ report: "overlap A", candidates: [] });
        },
      })),
    );
    const fakeB = createFakePi();
    piDualMemExtension(
      fakeB.api,
      sessionEndOptions(agentDir, root, () => ({
        async complete() {
          promptsB += 1;
          return JSON.stringify({ report: "overlap B", candidates: [] });
        },
      })),
    );
    const ctxA = createFakeContext({ cwd: root, sessionId: "session-a" });
    const ctxB = createFakeContext({ cwd: root, sessionId: "session-b" });
    await fakeA.emit("session_start", { type: "session_start", reason: "startup" }, ctxA);
    await fakeB.emit("session_start", { type: "session_start", reason: "startup" }, ctxB);
    await fakeA.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "overlap prompt" },
      ctxA,
    );
    await fakeA.emit("agent_settled", { type: "agent_settled", aborted: false }, ctxA);
    await started;
    await fakeB.emit("agent_settled", { type: "agent_settled", aborted: false }, ctxB);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(
      ctxB.testUi.notifications.some(
        (item) => item.message.includes("already running") || item.message.includes("skipped"),
      ),
    ).toBe(false);
    expect(promptsA).toBe(1);
    expect(promptsB).toBe(0);
    releaseA();
    await waitForState(dataDir, (candidate) => candidate?.lastSuccessAt !== undefined);
    await fakeA.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctxA);
    await fakeB.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctxB);
  });
  it("does not record an in-flight cancellation as a failed session-end attempt", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const { dataDir, fake, ctx } = await setup(() => ({
      async complete(_prompt, signal) {
        markStarted();
        return await new Promise<never>((_resolve, reject) => {
          const fail = () => {
            const error = new Error("provider aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (signal?.aborted) fail();
          else signal?.addEventListener("abort", fail, { once: true });
        });
      },
    }));
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "cancel prompt" },
      ctx,
    );
    await fake.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);
    await started;
    await fake.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    const deadline = Date.now() + 15_000;
    while (
      Date.now() < deadline &&
      !ctx.testUi.notifications.some((item) => item.message.includes("Dream cancelled."))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(ctx.testUi.notifications.some((item) => item.message.includes("Dream cancelled."))).toBe(
      true,
    );
    const state = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
    expect(state?.lastAttemptAt).toBeUndefined();
    expect(state?.lastError).toBeUndefined();
  });
});
