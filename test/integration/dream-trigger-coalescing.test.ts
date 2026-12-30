/**
 * Project-wide trigger coalescing integration: cross-session quiet window,
 * coalesced rerun after an active run, schedule single-writer state, and
 * deterministic missed nightly slots without a live session.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture-store.js";
import { DreamProjectActivityStore, DreamRerunRequestStore } from "../../src/dream-activity.js";
import { initialNightlyState, NightlyScheduleStore } from "../../src/dream-nightly.js";
import { SessionEndDreamStateStore } from "../../src/dream-session-end.js";
import { DreamManualRequestStore } from "../../src/dream-state.js";
import piDualMemExtension, { type ExtensionOptions } from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { fakeDreamRuntimeOpener } from "../support/dream-runtime.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const PROJECT_KEY = "trigger-coalescing-project";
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

async function addActiveCapture(dataDir: string, id: string): Promise<void> {
  const store = new CaptureStore(dataDir);
  await mkdir(store.recordsDir(PROJECT_KEY), { recursive: true });
  await writeFile(
    join(store.recordsDir(PROJECT_KEY), `${id}.json`),
    JSON.stringify({
      v: 1,
      id,
      projectKey: PROJECT_KEY,
      root: "/tmp/trigger-coalescing",
      cwd: "/tmp/trigger-coalescing",
      sessionId: "seed-session",
      createdAt: "2026-12-17T00:00:00.000Z",
      kind: "user",
      text: `Always keep trigger seed ${id} in mind`,
    }),
    "utf8",
  );
}

async function setup(config: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-trigger-coalescing-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    curate: { heuristics: false },
    ...config,
  });
  return { root, dataDir, agentDir };
}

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
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}
async function readReports(dataDir: string): Promise<string[]> {
  const dreamDir = join(dataDir, "dreams");
  const entries = await readdir(dreamDir, { withFileTypes: true }).catch(() => []);
  const paths = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => join(dreamDir, entry.name));
  return Promise.all(paths.map((path) => readFile(path, "utf8").catch(() => "")));
}

const coordinatorOptions = {
  coordinatorHeartbeatMs: 25,
  coordinatorTtlMs: 1000,
  coordinatorRetryMs: 25,
};

function dreamConfig(extra: Record<string, unknown> = {}) {
  return {
    model: { provider: "test", id: "dream-1" },
    ...extra,
  };
}

describe("project trigger coalescing", () => {
  it("runs once after a project-wide quiet window across two settling sessions", async () => {
    const { root, agentDir, dataDir } = await setup({
      project: { key: PROJECT_KEY },
      dream: dreamConfig({ sessionEnd: { enabled: true } }),
    });
    let prompts = 0;
    const complete = async () => {
      prompts += 1;
      return JSON.stringify({ report: "quiet window report", candidates: [] });
    };
    const options = {
      ...coordinatorOptions,
      sessionEndDebounceMs: 60,
      sessionEndMinIntervalMs: 0,
      sessionEndPollMs: 10,
      openDreamRuntime: fakeDreamRuntimeOpener(complete),
      now: () => new Date(2026, 11, 17, 12, 0, 0),
    };
    const sessionA = createSession(root, agentDir, options, "quiet-a");
    const sessionB = createSession(root, agentDir, options, "quiet-b");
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
      { ...createBeforeAgentStartEvent(), prompt: "Always use pnpm for installs in this repo." },
      sessionA.ctx,
    );
    await sessionB.fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "Always use pnpm for installs in this repo." },
      sessionB.ctx,
    );
    await sessionA.fake.emit(
      "agent_settled",
      { type: "agent_settled", aborted: false },
      sessionA.ctx,
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    await sessionB.fake.emit(
      "agent_settled",
      { type: "agent_settled", aborted: false },
      sessionB.ctx,
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(prompts).toBe(0);

    await waitUntil(() => prompts === 1, "session-end quiet window run");
    await waitUntil(async () => {
      const state = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
      return state?.lastSuccessAt !== undefined;
    }, "session-end state persisted");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(prompts).toBe(1);
    const state = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
    expect(state?.lastSuccessAt).toBe(new Date(2026, 11, 17, 12, 0, 0).toISOString());
    const marker = await new DreamProjectActivityStore(dataDir).load(PROJECT_KEY);
    expect(marker?.captureCount).toBe(2);
    expect(await new DreamRerunRequestStore(dataDir).load(PROJECT_KEY)).toBeUndefined();
    for (const session of [sessionA, sessionB]) {
      expect(
        session.ctx.testUi.notifications.some(
          (item) =>
            item.message.includes("already running") ||
            item.message.includes("Scheduled dream skipped"),
        ),
      ).toBe(false);
    }
  });

  it("coalesces activity and simultaneous manual/nightly/session-end triggers into one rerun", async () => {
    const now = new Date(2026, 11, 17, 3, 1, 0, 0);
    const { root, agentDir, dataDir } = await setup({
      project: { key: PROJECT_KEY },
      dream: dreamConfig({
        sessionEnd: { enabled: true },
        nightly: { enabled: true, at: "03:00" },
      }),
    });
    const nightlyStore = new NightlyScheduleStore(dataDir);
    await nightlyStore.save(PROJECT_KEY, {
      ...initialNightlyState(PROJECT_KEY, "03:00", new Date(2026, 11, 16, 3, 0, 0, 0)),
      nextRunAt: new Date(2026, 11, 18, 3, 0, 0, 0).toISOString(),
    });
    let releaseFirst!: (value: string) => void;
    const firstGate = new Promise<string>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let promptsA = 0;
    let promptsB = 0;
    const optionsA: ExtensionOptions = {
      ...coordinatorOptions,
      sessionEndDebounceMs: 15,
      sessionEndMinIntervalMs: 0,
      sessionEndPollMs: 5,
      nightlyPollMs: 10,
      now: () => now,
      openDreamRuntime: fakeDreamRuntimeOpener(async (_prompt, signal) => {
        promptsA += 1;
        if (promptsA === 1) {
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
        return JSON.stringify({ report: "coalesced follow-up report", candidates: [] });
      }),
    };
    const sessionA = createSession(root, agentDir, optionsA, "coalesce-a");
    const sessionB = createSession(
      root,
      agentDir,
      {
        ...optionsA,
        openDreamRuntime: fakeDreamRuntimeOpener(async () => {
          promptsB += 1;
          return JSON.stringify({ report: "non-leader report", candidates: [] });
        }),
      },
      "coalesce-b",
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

    await addActiveCapture(dataDir, "coalesce-initial");
    const started = await command(sessionA, "dream-nightly");
    expect(started).toContain("Dream started using test/dream-1.");
    await firstStarted;
    const dueNow = await nightlyStore.load(PROJECT_KEY);
    if (dueNow !== undefined) {
      await nightlyStore.save(PROJECT_KEY, {
        ...dueNow,
        nextRunAt: new Date(2026, 11, 17, 3, 0, 0, 0).toISOString(),
      });
    }

    await sessionB.fake.emit(
      "before_agent_start",
      { ...createBeforeAgentStartEvent(), prompt: "Always use pnpm for installs in this repo." },
      sessionB.ctx,
    );
    await sessionB.fake.emit(
      "agent_settled",
      { type: "agent_settled", aborted: false },
      sessionB.ctx,
    );
    const queued = await command(sessionB, "dream-nightly");
    expect(queued).toContain("Manual request queued.");
    const rerunStore = new DreamRerunRequestStore(dataDir);
    await waitUntil(
      async () => {
        const request = await rerunStore.load(PROJECT_KEY);
        return (
          request?.reasons.includes("nightly") === true &&
          request.reasons.includes("session-end") === true
        );
      },
      "coalesced rerun request",
      60_000,
    );

    releaseFirst(JSON.stringify({ report: "initial report", candidates: [] }));
    await waitUntil(
      async () => {
        if (promptsA !== 2) return false;
        const sessionEndState = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
        const nightlyState = await nightlyStore.load(PROJECT_KEY);
        return (
          sessionEndState?.lastSuccessAt !== undefined && nightlyState?.lastSuccessAt !== undefined
        );
      },
      "coalesced follow-up completion",
      60_000,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(promptsA).toBe(2);
    expect(promptsB).toBe(0);
    expect(await rerunStore.load(PROJECT_KEY)).toBeUndefined();
    expect(await new DreamManualRequestStore(dataDir).load(PROJECT_KEY)).toBeUndefined();
    const sessionEndState = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
    expect(sessionEndState?.lastSuccessAt).toBe(now.toISOString());
    const nightlyState = await nightlyStore.load(PROJECT_KEY);
    expect(nightlyState?.lastSuccessAt).toBe(now.toISOString());
    expect(nightlyState?.nextRunKind).toBe("nightly");
    expect(nightlyState?.skipped).toEqual([]);
  }, 150_000);

  it("keeps nightly and session-end schedule state single-writer and consistent across sessions", async () => {
    const now = new Date(2026, 11, 17, 3, 1, 0, 0);
    const { root, agentDir, dataDir } = await setup({
      project: { key: PROJECT_KEY },
      dream: dreamConfig({ nightly: { enabled: true, at: "03:00" } }),
    });
    const nightlyStore = new NightlyScheduleStore(dataDir);
    await nightlyStore.save(PROJECT_KEY, {
      ...initialNightlyState(PROJECT_KEY, "03:00", new Date(2026, 11, 16, 3, 0, 0, 0)),
      nextRunAt: new Date(2026, 11, 17, 3, 0, 0, 0).toISOString(),
    });
    let promptsA = 0;
    let promptsB = 0;
    const optionsA: ExtensionOptions = {
      ...coordinatorOptions,
      nightlyPollMs: 10,
      now: () => now,
      openDreamRuntime: fakeDreamRuntimeOpener(async () => {
        promptsA += 1;
        return JSON.stringify({ report: "single writer report", candidates: [] });
      }),
    };
    const sessionA = createSession(root, agentDir, optionsA, "writer-a");
    const sessionB = createSession(
      root,
      agentDir,
      {
        ...optionsA,
        openDreamRuntime: fakeDreamRuntimeOpener(async () => {
          promptsB += 1;
          return JSON.stringify({ report: "non-owner report", candidates: [] });
        }),
      },
      "writer-b",
    );
    await addActiveCapture(dataDir, "single-writer-seed");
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
    await waitUntil(
      async () => (await nightlyStore.load(PROJECT_KEY))?.lastSuccessAt !== undefined,
      "nightly run",
    );
    expect(promptsA).toBe(1);
    expect(promptsB).toBe(0);
    const settled = await nightlyStore.load(PROJECT_KEY);
    expect(settled?.lastSuccessAt).toBe(now.toISOString());
    expect(settled?.nextRunAt).toBe(new Date(2026, 11, 18, 3, 0, 0, 0).toISOString());

    const sessionEndStore = new SessionEndDreamStateStore(dataDir);
    await sessionEndStore.save(PROJECT_KEY, {
      version: 2,
      projectKey: PROJECT_KEY,
      lastActivityKey: "baseline",
      lastSuccessAt: now.toISOString(),
    });
    await sessionB.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      sessionB.ctx,
    );
    await sessionB.fake.emit(
      "agent_settled",
      { type: "agent_settled", aborted: false },
      sessionB.ctx,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await sessionEndStore.load(PROJECT_KEY))?.lastActivityKey).toBe("baseline");
    expect((await nightlyStore.load(PROJECT_KEY))?.lastSuccessAt).toBe(now.toISOString());
    expect(promptsB).toBe(0);

    const storeLeft = new NightlyScheduleStore(dataDir);
    const storeRight = new NightlyScheduleStore(dataDir);
    const lockKey = "single-writer-lock-project";
    await storeLeft.save(lockKey, initialNightlyState(lockKey, "03:00", now));
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        (index % 2 === 0 ? storeLeft : storeRight).update(lockKey, (current) => ({
          ...(current ?? initialNightlyState(lockKey, "03:00", now)),
          failureCount: (current?.failureCount ?? 0) + 1,
        })),
      ),
    );
    expect((await storeLeft.load(lockKey))?.failureCount).toBe(12);

    const sessionEndLeft = new SessionEndDreamStateStore(dataDir);
    const sessionEndRight = new SessionEndDreamStateStore(dataDir);
    await sessionEndLeft.save(lockKey, { version: 2, projectKey: lockKey });
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        (index % 2 === 0 ? sessionEndLeft : sessionEndRight).update(lockKey, (current) => ({
          version: 2,
          projectKey: lockKey,
          lastError: `error-${(Number(current?.lastError?.slice(6) ?? 0) + 1).toString()}`,
        })),
      ),
    );
    expect((await sessionEndLeft.load(lockKey))?.lastError).toBe("error-10");
  });

  it("catches up a missed nightly slot once on session start without skip reasons in the prompt", async () => {
    const now = new Date(2026, 11, 17, 4, 0, 0, 0);
    const { root, agentDir, dataDir } = await setup({
      project: { key: PROJECT_KEY },
      dream: dreamConfig({ nightly: { enabled: true, at: "03:00" } }),
    });
    const nightlyStore = new NightlyScheduleStore(dataDir);
    const missedDue = new Date(2026, 11, 17, 3, 0, 0, 0);
    await nightlyStore.save(PROJECT_KEY, {
      ...initialNightlyState(PROJECT_KEY, "03:00", new Date(2026, 11, 16, 3, 0, 0, 0)),
      nextRunAt: missedDue.toISOString(),
    });
    const prompts: string[] = [];
    const session = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        nightlyPollMs: 10,
        now: () => now,
        openDreamRuntime: fakeDreamRuntimeOpener(async (prompt) => {
          prompts.push(prompt);
          return JSON.stringify({ report: "missed catch-up report", candidates: [] });
        }),
      },
      "missed-window",
    );
    await addActiveCapture(dataDir, "missed-window-seed");
    await session.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      session.ctx,
    );
    const expectedNext = new Date(2026, 11, 18, 3, 0, 0, 0).toISOString();
    await waitUntil(async () => {
      const state = await nightlyStore.load(PROJECT_KEY);
      return prompts.length === 1 && state?.lastSuccessAt === now.toISOString();
    }, "missed slot caught up on session start");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain("Scheduled dream skipped");
    expect(prompts[0]).not.toContain("(missed)");
    expect(
      session.ctx.testUi.notifications.some(
        (item) =>
          item.message.includes("Scheduled dream skipped") || item.message.includes("(missed)"),
      ),
    ).toBe(false);
    const state = await nightlyStore.load(PROJECT_KEY);
    expect(state).toMatchObject({
      lastSuccessAt: now.toISOString(),
      nextRunAt: expectedNext,
      nextRunKind: "nightly",
      skipped: [],
    });
    expect(state?.missedCatchUp).toBeUndefined();
  });

  it("passes session-end previous errors through the coordinator trigger path", async () => {
    const now = new Date(2026, 11, 17, 12, 0, 0, 0);
    const { root, agentDir, dataDir } = await setup({
      project: { key: PROJECT_KEY },
      dream: dreamConfig({ sessionEnd: { enabled: true } }),
    });
    await new SessionEndDreamStateStore(dataDir).save(PROJECT_KEY, {
      version: 2,
      projectKey: PROJECT_KEY,
      lastActivityKey: "stale-baseline",
      lastError: "session-end provider failed",
    });
    const prompts: string[] = [];
    const session = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        sessionEndDebounceMs: 5,
        sessionEndMinIntervalMs: 0,
        sessionEndPollMs: 10,
        now: () => now,
        openDreamRuntime: fakeDreamRuntimeOpener(async (prompt) => {
          prompts.push(prompt);
          return JSON.stringify({
            report: "session-end previous error report",
            candidates: [
              {
                action: "upsert",
                scope: "global",
                category: "convention",
                name: "session-end-previous-error-note",
                description: "session-end previous error test candidate",
                content: "Keep this candidate pending.",
                reason: "test",
              },
            ],
          });
        }),
      },
      "previous-error-session-end",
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
    await waitUntil(() => prompts.length === 1, "session-end previous error run");
    const sessionEndStore = new SessionEndDreamStateStore(dataDir);
    await waitUntil(async () => {
      const current = await sessionEndStore.load(PROJECT_KEY);
      return current?.lastSuccessAt === now.toISOString();
    }, "session-end previous error run");
    const reports = await readReports(dataDir);
    expect(
      reports.some((report) =>
        report.includes("Previous scheduled dream failed: session-end provider failed"),
      ),
    ).toBe(true);
    const state = await new SessionEndDreamStateStore(dataDir).load(PROJECT_KEY);
    expect(state?.lastSuccessAt).toBe(now.toISOString());
    expect(state?.lastError).toBeUndefined();
  });

  it("prefers nightly previous errors over session-end errors when both triggers coalesce", async () => {
    const now = new Date(2026, 11, 17, 3, 1, 0, 0);
    const { root, agentDir, dataDir } = await setup({
      project: { key: PROJECT_KEY },
      dream: dreamConfig({
        sessionEnd: { enabled: true },
        nightly: { enabled: true, at: "03:00" },
      }),
    });
    await new NightlyScheduleStore(dataDir).save(PROJECT_KEY, {
      ...initialNightlyState(PROJECT_KEY, "03:00", new Date(2026, 11, 16, 3, 0, 0, 0)),
      nextRunAt: new Date(2026, 11, 17, 3, 0, 0, 0).toISOString(),
      lastError: "nightly provider failed",
    });
    await new SessionEndDreamStateStore(dataDir).save(PROJECT_KEY, {
      version: 2,
      projectKey: PROJECT_KEY,
      lastActivityKey: "stale-baseline",
      lastError: "session-end provider failed",
    });
    await new DreamProjectActivityStore(dataDir).recordSettled({
      projectKey: PROJECT_KEY,
      sessionId: "seed-session",
      activityKey: "changed-activity",
      captureCount: 1,
      observedAtMs: now.getTime() - 10_000,
    });
    const prompts: string[] = [];
    const session = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        sessionEndDebounceMs: 0,
        sessionEndMinIntervalMs: 0,
        sessionEndPollMs: 10,
        nightlyPollMs: 10,
        now: () => now,
        openDreamRuntime: fakeDreamRuntimeOpener(async (prompt) => {
          prompts.push(prompt);
          return JSON.stringify({
            report: "nightly priority report",
            candidates: [
              {
                action: "upsert",
                scope: "global",
                category: "convention",
                name: "nightly-priority-note",
                description: "nightly previous error test candidate",
                content: "Keep this candidate pending.",
                reason: "test",
              },
            ],
          });
        }),
      },
      "previous-error-nightly-priority",
    );
    await addActiveCapture(dataDir, "nightly-priority-seed");
    await session.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      session.ctx,
    );
    await waitUntil(() => prompts.length === 1, "coalesced nightly previous error run");
    await waitUntil(async () => {
      const reports = await readReports(dataDir);
      return reports.some((report) =>
        report.includes("Previous scheduled dream failed: nightly provider failed"),
      );
    }, "nightly previous error report");
    const nightlyReports = await readReports(dataDir);
    expect(nightlyReports.every((report) => !report.includes("session-end provider failed"))).toBe(
      true,
    );
  });

  it("prefers manual previous errors over nightly errors through the coordinator path", async () => {
    const now = new Date(2026, 11, 17, 3, 1, 0, 0);
    const { root, agentDir, dataDir } = await setup({
      project: { key: PROJECT_KEY },
      dream: dreamConfig({ nightly: { enabled: true, at: "03:00" } }),
    });
    await new NightlyScheduleStore(dataDir).save(PROJECT_KEY, {
      ...initialNightlyState(PROJECT_KEY, "03:00", new Date(2026, 11, 16, 3, 0, 0, 0)),
      nextRunAt: new Date(2026, 11, 17, 3, 0, 0, 0).toISOString(),
      lastError: "nightly provider failed",
    });
    await new DreamManualRequestStore(dataDir).enqueue({
      projectKey: PROJECT_KEY,
      sessionId: "manual-seed",
      previousError: "manual provider failed",
    });
    const prompts: string[] = [];
    const session = createSession(
      root,
      agentDir,
      {
        ...coordinatorOptions,
        nightlyPollMs: 10,
        now: () => now,
        openDreamRuntime: fakeDreamRuntimeOpener(async (prompt) => {
          prompts.push(prompt);
          return JSON.stringify({
            report: "manual priority report",
            candidates: [
              {
                action: "upsert",
                scope: "global",
                category: "convention",
                name: "manual-priority-note",
                description: "manual previous error test candidate",
                content: "Keep this candidate pending.",
                reason: "test",
              },
            ],
          });
        }),
      },
      "previous-error-manual-priority",
    );
    await addActiveCapture(dataDir, "manual-priority-seed");
    await session.fake.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      session.ctx,
    );
    await waitUntil(() => prompts.length === 1, "coalesced manual previous error run");
    await waitUntil(async () => {
      const reports = await readReports(dataDir);
      return reports.some((report) =>
        report.includes("Previous scheduled dream failed: manual provider failed"),
      );
    }, "manual previous error report");
    const manualReports = await readReports(dataDir);
    expect(manualReports.every((report) => !report.includes("nightly provider failed"))).toBe(true);
  });
});
