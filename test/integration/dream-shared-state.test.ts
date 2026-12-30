/**
 * Shared project dream state across sessions: cross-session widget and dream-view
 * reads, stale heartbeats, corrupt/missing state, metadata-only contents, and
 * lock contention shown as another session running.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { DreamProjectStateStore } from "../../src/dream-state.js";
import piDualMemExtension, { type ExtensionOptions } from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { fakeDreamRuntimeOpener } from "../support/dream-runtime.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const PROJECT_KEY = "shared-state-project";
const roots: string[] = [];
const sessions: Array<{
  sessionId: string;
  fake: ReturnType<typeof createFakePi>;
  ctx: ReturnType<typeof createFakeContext>;
}> = [];
const ESC = String.fromCharCode(27);

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
}

afterEach(async () => {
  for (const session of sessions) {
    await session.fake
      .emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, session.ctx)
      .catch(() => undefined);
  }
  sessions.length = 0;
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-shared-state-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...config });
  return { root, dataDir, agentDir };
}

function baseConfig(extra: Record<string, unknown> = {}) {
  return {
    project: { key: PROJECT_KEY },
    domains: { definitions: { git: "Git conventions" }, defaults: ["git"] },
    dream: {
      model: { provider: "test", id: "dream-1" },
      sessionEnd: { enabled: false },
    },
    ...extra,
  };
}

const coordinatorOptions = {
  coordinatorHeartbeatMs: 25,
  coordinatorTtlMs: 1000,
  coordinatorRetryMs: 25,
  dreamStatePollMs: 20,
};

function createSession(
  root: string,
  agentDir: string,
  options: Omit<ExtensionOptions, "agentDir" | "cwd">,
  sessionId: string,
) {
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root, ...options });
  const ctx = createFakeContext({ cwd: root, sessionId });
  const session = { sessionId, fake, ctx };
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

function statusText(session: { ctx: ReturnType<typeof createFakeContext> }): string {
  const component = session.ctx.testUi.widgetComponents.get("pi-dual-mem-status");
  return stripAnsi(component?.render(120).join("\n") ?? "");
}

async function upsertEntry(
  session: { fake: ReturnType<typeof createFakePi>; ctx: ReturnType<typeof createFakeContext> },
  params: Record<string, unknown>,
): Promise<void> {
  const upsert = session.fake.tools.get("dual_mem_upsert");
  const result = await upsert?.execute("pending", params, undefined, undefined, session.ctx);
  if (result?.isError === true) throw new Error(`upsert failed: ${JSON.stringify(result.details)}`);
}

describe("shared project dream state across sessions", () => {
  it("lets another session read running and last progress from shared state without writing it", async () => {
    const { root, agentDir, dataDir } = await setup(
      baseConfig({
        writePolicy: { global: "confirm" },
      }),
    );
    let release: ((value: string) => void) | undefined;
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    let promptsA = 0;
    let promptsB = 0;
    const openFor = (counter: () => void) =>
      fakeDreamRuntimeOpener(async () => {
        counter();
        return gate;
      });
    const sessionA = createSession(
      root,
      agentDir,
      { ...coordinatorOptions, openDreamRuntime: openFor(() => (promptsA += 1)) },
      "session-a",
    );
    const sessionB = createSession(
      root,
      agentDir,
      { ...coordinatorOptions, openDreamRuntime: openFor(() => (promptsB += 1)) },
      "session-b",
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
    await upsertEntry(sessionA, {
      scope: "global",
      category: "preference",
      name: "local-pending",
      description: "pending local note",
      content: "pending local content",
    });
    try {
      await sessionA.fake.emit(
        "before_agent_start",
        { ...createBeforeAgentStartEvent(), prompt: "shared state seed capture" },
        sessionA.ctx,
      );
      const started = await command(sessionA, "dream-nightly");
      expect(started).toContain("Dream started using test/dream-1.");
      const stateStore = new DreamProjectStateStore(dataDir);
      await waitUntil(async () => {
        const state = await stateStore.load(PROJECT_KEY);
        return state?.active?.sessionId === "session-a" && state?.active?.stage === "asking-model";
      }, "coordinator active shared state");
      const rawBefore = await readFile(stateStore.pathFor(PROJECT_KEY), "utf8");
      expect(rawBefore).not.toContain("pending local content");
      expect(JSON.parse(rawBefore).active).not.toHaveProperty("pendingLocal");

      await sessionB.fake.emit(
        "before_agent_start",
        { ...createBeforeAgentStartEvent(), prompt: "" },
        sessionB.ctx,
      );
      await waitUntil(() => {
        const text = statusText(sessionB);
        return text.includes("dream running") && text.includes("asking model");
      }, "non-coordinator running widget");
      const stripHeartbeat = (raw: string): string => {
        const parsed = JSON.parse(raw) as { active?: Record<string, unknown> };
        if (parsed.active === undefined) return JSON.stringify(parsed);
        const active = { ...parsed.active };
        delete active.heartbeatAt;
        return JSON.stringify({ ...parsed, active });
      };
      await waitUntil(async () => {
        const raw = await readFile(stateStore.pathFor(PROJECT_KEY), "utf8");
        return stripHeartbeat(raw) === stripHeartbeat(rawBefore);
      }, "shared state unchanged by reader");
      const runningText = statusText(sessionB);
      expect(runningText).not.toContain("pending");
      expect(promptsA).toBe(1);
      expect(promptsB).toBe(0);

      release?.(
        JSON.stringify({
          report: "MODEL_OUTPUT_SECRET report",
          candidates: [
            {
              action: "upsert",
              scope: "global",
              category: "convention",
              name: "secret-candidate",
              description: "candidate from model",
              content: "MODEL_OUTPUT_SECRET candidate content",
            },
          ],
        }),
      );
      await waitUntil(async () => {
        const state = await stateStore.load(PROJECT_KEY);
        return state?.active === undefined && state?.last?.outcome === "completed";
      }, "coordinator last shared state");
      await waitUntil(() => statusText(sessionB).includes("dream completed"), "reader last widget");
      const rawFinal = await readFile(stateStore.pathFor(PROJECT_KEY), "utf8");
      expect(rawFinal).not.toContain("MODEL_OUTPUT_SECRET");
      expect(rawFinal).not.toContain("candidate from model");
      expect(JSON.parse(rawFinal).last).toMatchObject({ outcome: "completed" });
    } finally {
      release?.(JSON.stringify({ report: "cleanup", candidates: [] }));
    }
  });

  it("shows a stale active heartbeat as interrupted/unknown instead of running", async () => {
    const { root, agentDir, dataDir } = await setup(baseConfig());
    const stateStore = new DreamProjectStateStore(dataDir);
    const stale = new Date(Date.now() - 10_000).toISOString();
    await stateStore.updateActive(PROJECT_KEY, {
      runId: "stale-run",
      sessionId: "old-session",
      pid: 99,
      hostname: "host",
      startedAt: stale,
      heartbeatAt: stale,
      stage: "asking-model",
      model: "test/dream-1",
    });
    const session = createSession(
      root,
      agentDir,
      { ...coordinatorOptions, dreamStatePollMs: 0 },
      "reader-session",
    );
    await session.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      session.ctx,
    );
    await waitUntil(() => statusText(session).includes("dream interrupted"), "stale widget");
    const text = statusText(session);
    expect(text).toContain("heartbeat expired");
    expect(text).not.toContain("dream running");
    expect(text).toContain("dream interrupted · just now");
    await waitUntil(async () => {
      const raw = await readFile(stateStore.pathFor(PROJECT_KEY), "utf8").catch(() => "");
      return raw.includes('"last"') && !raw.includes('"active"');
    }, "settled shared state");
    const persisted = JSON.parse(await readFile(stateStore.pathFor(PROJECT_KEY), "utf8"));
    expect(persisted.active).toBeUndefined();
    expect(persisted.last).toMatchObject({
      outcome: "interrupted",
      model: "test/dream-1",
      error: "Dream heartbeat expired; the outcome is unknown.",
    });
    expect(persisted.last.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("clears stale shared running state when its file disappears during polling", async () => {
    const { root, agentDir, dataDir } = await setup(baseConfig());
    const stateStore = new DreamProjectStateStore(dataDir);
    const now = new Date().toISOString();
    await stateStore.updateActive(PROJECT_KEY, {
      runId: "vanished-run",
      sessionId: "vanished-session",
      pid: 42,
      hostname: "host",
      startedAt: now,
      heartbeatAt: now,
      stage: "asking-model",
    });
    const session = createSession(
      root,
      agentDir,
      { ...coordinatorOptions, dreamStatePollMs: 20 },
      "vanished-reader",
    );
    await session.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      session.ctx,
    );
    await waitUntil(() => statusText(session).includes("dream running"), "shared running state");
    await rm(stateStore.pathFor(PROJECT_KEY), { force: true });
    await waitUntil(
      () => !statusText(session).includes("dream running"),
      "stale shared state cleared",
    );
  });

  it("treats corrupt shared state as missing without breaking the status widget", async () => {
    const { root, agentDir, dataDir } = await setup(baseConfig());
    const stateStore = new DreamProjectStateStore(dataDir);
    const path = stateStore.pathFor(PROJECT_KEY);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json", "utf8");
    const session = createSession(
      root,
      agentDir,
      { ...coordinatorOptions, dreamStatePollMs: 0 },
      "corrupt-reader",
    );
    await session.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      session.ctx,
    );
    const component = session.ctx.testUi.widgetComponents.get("pi-dual-mem-status");
    expect(component).toBeDefined();
    expect(statusText(session)).not.toContain("dream running");
  });

  it("shows lock contention as another session running rather than a skipped dream", async () => {
    const { root, agentDir, dataDir } = await setup(baseConfig());
    const captureStore = new CaptureStore(dataDir);
    const lock = await captureStore.acquireDreamLock(PROJECT_KEY, "other-session");
    expect(lock.ok).toBe(true);
    if (!lock.ok) return;
    try {
      const stateStore = new DreamProjectStateStore(dataDir);
      const now = new Date().toISOString();
      await stateStore.updateActive(PROJECT_KEY, {
        runId: "other-run",
        sessionId: "other-session",
        pid: 1,
        hostname: "host",
        startedAt: now,
        heartbeatAt: now,
        stage: "scanning",
      });
      const session = createSession(
        root,
        agentDir,
        {
          ...coordinatorOptions,
          openDreamRuntime: fakeDreamRuntimeOpener(async () => {
            throw new Error("provider must not run on lock contention");
          }),
        },
        "contending-session",
      );
      await session.fake.emit(
        "session_start",
        { type: "session_start", reason: "startup" },
        session.ctx,
      );
      const started = await command(session, "dream-nightly");
      expect(started).toContain("Dream started using test/dream-1.");
      await waitUntil(
        () =>
          session.ctx.testUi.notifications.some((item) =>
            item.message.includes("already running in another session"),
          ),
        "lock contention notice",
      );
      expect(
        session.ctx.testUi.notifications.some((item) => item.message.includes("Dream failed")),
      ).toBe(false);
      const state = await stateStore.load(PROJECT_KEY);
      expect(state?.active?.runId).toBe("other-run");
      expect(state?.last).toBeUndefined();
      await waitUntil(
        () => statusText(session).includes("dream running"),
        "contention running widget",
      );
      expect(statusText(session)).not.toContain("dream skipped");
    } finally {
      await lock.release();
    }
  });

  it("shows another session's running dream within the debounce window at the idle poll cap", async () => {
    const { root, agentDir, dataDir } = await setup(baseConfig());
    const stateStore = new DreamProjectStateStore(dataDir);
    // The watcher only arms when the state directory already exists.
    await mkdir(stateStore.stateDir(), { recursive: true });
    let release: ((value: string) => void) | undefined;
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    const openGated = () => fakeDreamRuntimeOpener(async () => gate);
    const leader = createSession(
      root,
      agentDir,
      { ...coordinatorOptions, dreamStatePollMs: 60_000, openDreamRuntime: openGated() },
      "leader-session",
    );
    const reader = createSession(
      root,
      agentDir,
      { ...coordinatorOptions, dreamStatePollMs: 60_000, openDreamRuntime: openGated() },
      "idle-reader",
    );
    await leader.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      leader.ctx,
    );
    await reader.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      reader.ctx,
    );
    try {
      await leader.fake.emit(
        "before_agent_start",
        { ...createBeforeAgentStartEvent(), prompt: "watcher shared state seed" },
        leader.ctx,
      );
      const started = await command(leader, "dream-nightly");
      expect(started).toContain("Dream started using test/dream-1.");
      await waitUntil(async () => {
        const state = await stateStore.load(PROJECT_KEY);
        return state?.active?.sessionId === "leader-session";
      }, "leader active shared state");
      await waitUntil(
        () => statusText(reader).includes("dream running"),
        "watcher-driven running widget",
        2_000,
      );
    } finally {
      release?.(JSON.stringify({ report: "cleanup", candidates: [] }));
    }
  });
});
