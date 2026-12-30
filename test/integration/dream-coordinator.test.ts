/**
 * Project-level dream coordination across sessions: one scheduler owner,
 * leader-only state writes, coordinated manual requests, deterministic
 * scheduled domains, lazy writable durable runtime, and shutdown takeover.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { DreamCoordinatorStore } from "../../src/dream-coordinator.js";
import { SessionEndDreamStateStore } from "../../src/dream-session-end.js";
import { DreamManualRequestStore, DreamProjectStateStore } from "../../src/dream-state.js";
import piDualMemExtension, { type ExtensionOptions } from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { fakeDreamRuntimeOpener } from "../support/dream-runtime.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const PROJECT_KEY = "coordinator-project";
const roots: string[] = [];
const sessions: Array<{
  sessionId: string;
  fake: ReturnType<typeof createFakePi>;
  ctx: ReturnType<typeof createFakeContext>;
}> = [];

afterEach(async () => {
  for (const session of sessions) {
    await session.fake
      .emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, session.ctx)
      .catch(() => undefined);
  }
  sessions.length = 0;
  await Promise.all(
    roots.map((root) =>
      rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    ),
  );
  roots.length = 0;
});

async function setup(config: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-coordinator-int-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  return { root, dataDir, agentDir };
}

function createSession(
  root: string,
  agentDir: string,
  options: Omit<ExtensionOptions, "agentDir" | "cwd">,
  input: { sessionId: string; branch?: unknown[] },
) {
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root, ...options });
  const ctx = createFakeContext({
    cwd: root,
    sessionId: input.sessionId,
    ...(input.branch === undefined ? {} : { branch: input.branch }),
  });
  const session = { sessionId: input.sessionId, fake, ctx };
  sessions.push(session);
  return session;
}

async function command(
  session: { fake: ReturnType<typeof createFakePi>; ctx: ReturnType<typeof createFakeContext> },
  args: string,
): Promise<string> {
  const commandEntry = session.fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  const before = session.ctx.testUi.notifications.length;
  await commandEntry.handler(args, session.ctx as unknown as ExtensionCommandContext);
  return session.ctx.testUi.notifications
    .slice(before)
    .map((item) => item.message)
    .join("\n");
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function baseConfig(extra: Record<string, unknown> = {}) {
  return {
    project: { key: PROJECT_KEY },
    domains: {
      definitions: {
        git: "Git conventions",
        typescript: "TypeScript conventions",
      },
      defaults: ["git"],
    },
    dream: {
      model: { provider: "test", id: "dream-1" },
      sessionEnd: { enabled: false },
    },
    curate: { heuristics: false },
    ...extra,
  };
}

const coordinatorOptions = {
  coordinatorHeartbeatMs: 25,
  coordinatorTtlMs: 1000,
  coordinatorRetryMs: 25,
};

describe("project dream coordination", () => {
  it("keeps schedule state and execution with the leader session", async () => {
    const { root, agentDir, dataDir } = await setup(
      baseConfig({
        dream: {
          model: { provider: "test", id: "dream-1" },
          sessionEnd: { enabled: true },
        },
      }),
    );
    let promptsA = 0;
    let promptsB = 0;
    const sessionA = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        sessionEndDebounceMs: 5,
        sessionEndMinIntervalMs: 0,
        openDreamRuntime: fakeDreamRuntimeOpener(() => {
          promptsA += 1;
          return JSON.stringify({ report: "leader scheduled report", candidates: [] });
        }),
      },
      { sessionId: "session-a" },
    );
    const sessionB = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        sessionEndDebounceMs: 5,
        sessionEndMinIntervalMs: 0,
        openDreamRuntime: fakeDreamRuntimeOpener(() => {
          promptsB += 1;
          return JSON.stringify({ report: "non-leader should not run", candidates: [] });
        }),
      },
      { sessionId: "session-b" },
    );

    await sessionA.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionA.ctx,
    );
    const scheduleStore = new SessionEndDreamStateStore(dataDir);
    const baseline = await readFile(scheduleStore.pathFor(PROJECT_KEY), "utf8");

    await sessionB.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionB.ctx,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await readFile(scheduleStore.pathFor(PROJECT_KEY), "utf8")).toBe(baseline);

    await sessionB.fake.emit(
      "agent_settled",
      { type: "agent_settled", aborted: false },
      sessionB.ctx,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(promptsB).toBe(0);
    expect(await readFile(scheduleStore.pathFor(PROJECT_KEY), "utf8")).toBe(baseline);
    expect(
      sessionB.ctx.testUi.notifications.some(
        (item) => item.message.includes("already running") || item.message.includes("skipped"),
      ),
    ).toBe(false);

    await sessionA.fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "Always use pnpm for installs in this repo." },
      sessionA.ctx,
    );
    await sessionA.fake.emit(
      "agent_settled",
      { type: "agent_settled", aborted: false },
      sessionA.ctx,
    );
    await waitUntil(
      async () => (await scheduleStore.load(PROJECT_KEY))?.lastSuccessAt !== undefined,
      "leader scheduled dream",
    );
    const projectState = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
    expect(projectState?.last?.outcome).toBe("completed");
    expect(promptsA).toBe(1);
    expect(promptsB).toBe(0);
  });

  it("queues one coalesced manual request from a non-owner and honors its domain snapshot", async () => {
    const { root, agentDir, dataDir } = await setup(
      baseConfig({
        dream: {
          model: { provider: "test", id: "dream-1" },
          sessionEnd: { enabled: false },
        },
      }),
    );
    let releaseFirst!: (value: string) => void;
    const firstGate = new Promise<string>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let createdA = 0;
    let callsA = 0;
    let createdB = 0;
    let callsB = 0;
    let opensA = 0;
    let opensB = 0;
    const openLeaseSessions: Array<string | undefined> = [];
    const openerFor = (side: "A" | "B"): NonNullable<ExtensionOptions["openDreamRuntime"]> => {
      const open = fakeDreamRuntimeOpener(async (_prompt, signal) => {
        if (side === "A") {
          callsA += 1;
          if (callsA === 1) {
            markFirstStarted();
            return await new Promise<string>((resolve, reject) => {
              const abort = (): void => {
                const error = new Error("provider aborted");
                error.name = "AbortError";
                reject(error);
              };
              if (signal?.aborted) {
                abort();
                return;
              }
              signal?.addEventListener("abort", abort, { once: true });
              void firstGate.then((value) => {
                signal?.removeEventListener("abort", abort);
                resolve(value);
              });
            });
          }
          return JSON.stringify({ report: "follow-up report", candidates: [] });
        }
        callsB += 1;
        return JSON.stringify({ report: "non-owner report", candidates: [] });
      });
      return async (input) => {
        if (side === "A") {
          opensA += 1;
          createdA += 1;
        } else {
          opensB += 1;
          createdB += 1;
        }
        const lease = await new DreamCoordinatorStore(dataDir).load(PROJECT_KEY);
        openLeaseSessions.push(lease?.sessionId);
        return open(input);
      };
    };

    const sessionA = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        openDreamRuntime: openerFor("A"),
      },
      { sessionId: "session-a" },
    );
    const sessionB = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        openDreamRuntime: openerFor("B"),
      },
      {
        sessionId: "session-b",
        branch: [
          {
            type: "custom",
            customType: "pi-dual-mem:session-domains",
            data: {
              sessionId: "session-b",
              domains: ["typescript"],
              createdAt: "2026-01-02T03:04:05.000Z",
            },
          },
        ],
      },
    );

    await sessionA.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionA.ctx,
    );
    await sessionB.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionB.ctx,
    );
    expect((await new DreamCoordinatorStore(dataDir).load(PROJECT_KEY))?.sessionId).toBe(
      "session-a",
    );

    await sessionA.fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "coordinator leader seed" },
      sessionA.ctx,
    );
    const started = await command(sessionA, "dream-nightly");
    expect(started).toContain("Dream started using test/dream-1.");
    await firstStarted;
    await waitUntil(async () => {
      const state = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
      return (
        state?.active?.sessionId === "session-a" && state.active.domains?.includes("git") === true
      );
    }, "leader active state");
    const activeState = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
    expect(activeState?.active?.domains).toEqual(["git"]);

    const nonOwnerFirst = await command(sessionB, "dream-nightly");
    expect(nonOwnerFirst).toContain("Dream is coordinated by another session.");
    expect(nonOwnerFirst).toContain("Manual request queued.");
    expect(createdB).toBe(0);
    expect(callsB).toBe(0);
    expect(opensB).toBe(0);

    const nonOwnerSecond = await command(sessionB, "dream-nightly");
    expect(nonOwnerSecond).toContain("Dream is coordinated by another session.");
    expect(nonOwnerSecond).toContain("Manual request already queued.");
    expect(createdB).toBe(0);
    expect(callsB).toBe(0);
    expect(opensB).toBe(0);

    await sessionB.fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "coordinator follow-up seed" },
      sessionB.ctx,
    );
    releaseFirst(JSON.stringify({ report: "first report", candidates: [] }));
    await waitUntil(async () => {
      const state = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
      return (
        state?.active === undefined &&
        state?.last?.outcome === "completed" &&
        state.last.domains?.includes("typescript") === true
      );
    }, "coalesced follow-up dream");

    expect(callsA).toBe(2);
    expect(createdB).toBe(0);
    expect(callsB).toBe(0);
    expect(opensB).toBe(0);
    expect(createdA).toBeGreaterThanOrEqual(2);
    expect(opensA).toBeGreaterThanOrEqual(2);
    expect(openLeaseSessions.length).toBeGreaterThanOrEqual(2);
    expect(openLeaseSessions.every((sessionId) => sessionId === "session-a")).toBe(true);
    expect(await new DreamManualRequestStore(dataDir).load(PROJECT_KEY)).toBeUndefined();
    expect((await new DreamCoordinatorStore(dataDir).load(PROJECT_KEY))?.sessionId).toBe(
      "session-a",
    );
  });

  it("uses project-level domains for scheduled dreams even when the leader has a session override", async () => {
    const { root, agentDir, dataDir } = await setup(
      baseConfig({
        dream: {
          model: { provider: "test", id: "dream-1" },
          sessionEnd: { enabled: true },
        },
      }),
    );
    let prompts = 0;
    const session = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        sessionEndDebounceMs: 5,
        sessionEndMinIntervalMs: 0,
        openDreamRuntime: fakeDreamRuntimeOpener(() => {
          prompts += 1;
          return JSON.stringify({ report: "scheduled domain report", candidates: [] });
        }),
      },
      {
        sessionId: "session-a",
        branch: [
          {
            type: "custom",
            customType: "pi-dual-mem:session-domains",
            data: {
              sessionId: "session-a",
              domains: ["typescript"],
              createdAt: "2026-01-02T03:04:05.000Z",
            },
          },
        ],
      },
    );

    await session.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      session.ctx,
    );
    await session.fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "Always use pnpm for installs in this repo." },
      session.ctx,
    );
    await session.fake.emit(
      "agent_settled",
      { type: "agent_settled", aborted: false },
      session.ctx,
    );
    await waitUntil(async () => {
      const state = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
      return state?.last?.outcome === "completed";
    }, "scheduled domain dream");

    const state = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
    expect(prompts).toBe(1);
    expect(state?.last?.domains).toContain("git");
    expect(state?.last?.domains).not.toContain("typescript");
    expect(state?.active).toBeUndefined();
  });

  it("records an interrupted active run on shutdown, releases the lease, and lets another session take over", async () => {
    const { root, agentDir, dataDir } = await setup(baseConfig());
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let streamSignal: AbortSignal | undefined;
    let promptsA = 0;
    let promptsB = 0;
    const sessionA = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        openDreamRuntime: fakeDreamRuntimeOpener(async (_prompt, signal) => {
          promptsA += 1;
          streamSignal = signal;
          markStarted();
          return await new Promise<never>((_resolve, reject) => {
            const abort = (): void => {
              const error = new Error("provider aborted");
              error.name = "AbortError";
              reject(error);
            };
            if (signal?.aborted) abort();
            else signal?.addEventListener("abort", abort, { once: true });
          });
        }),
      },
      { sessionId: "session-a" },
    );
    const sessionB = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        openDreamRuntime: fakeDreamRuntimeOpener(() => {
          promptsB += 1;
          return JSON.stringify({ report: "takeover report", candidates: [] });
        }),
      },
      { sessionId: "session-b" },
    );

    await sessionA.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionA.ctx,
    );
    await sessionB.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionB.ctx,
    );
    await sessionA.fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "interrupted run seed" },
      sessionA.ctx,
    );
    const startedResult = await command(sessionA, "dream-nightly");
    expect(startedResult).toContain("Dream started using test/dream-1.");
    await started;
    expect(streamSignal?.aborted).toBe(false);

    await sessionA.fake.emit(
      "session_shutdown",
      { type: "session_shutdown", reason: "quit" },
      sessionA.ctx,
    );
    expect(streamSignal?.aborted).toBe(true);
    expect(await new DreamCoordinatorStore(dataDir).load(PROJECT_KEY)).toBeUndefined();
    const interrupted = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
    expect(interrupted?.active).toBeUndefined();
    expect(interrupted?.last?.outcome).toBe("interrupted");

    const takeover = await command(sessionB, "dream-nightly");
    expect(takeover).toContain("Dream started using test/dream-1.");
    await waitUntil(async () => {
      const state = await new DreamProjectStateStore(dataDir).load(PROJECT_KEY);
      return state?.last?.outcome === "completed";
    }, "takeover dream completion");
    expect(promptsA).toBe(1);
    expect(promptsB).toBe(1);
    expect((await new DreamCoordinatorStore(dataDir).load(PROJECT_KEY))?.sessionId).toBe(
      "session-b",
    );
  });
});
