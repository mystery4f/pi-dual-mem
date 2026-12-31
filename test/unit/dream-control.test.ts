/**
 * Unit coverage for the extracted dream lifecycle command actions: manual run,
 * live steer, retry and conversation reset, driven through the module seam with
 * mocked config, project resolution, journal, project state, runtime and
 * trigger callbacks.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it, vi } from "vitest";
import { type DreamModelConfig, type DualMemConfig, resolveConfig } from "../../src/config.js";
import {
  createDreamControl,
  type DreamControlContext,
  type DreamControlDeps,
} from "../../src/dream-control.js";

type Shape = DreamControlDeps<DreamControlContext>;
type DreamControlProjectOptions = Parameters<Shape["resolveCaptureProject"]>[1];
type DreamControlProject = NonNullable<Awaited<ReturnType<Shape["resolveCaptureProject"]>>>;
type DreamControlJournalEntry = NonNullable<Awaited<ReturnType<Shape["loadJournal"]>>>;
type ProjectStateStore = Shape["projectStateStore"];
type DreamControlProjectState = NonNullable<Awaited<ReturnType<ProjectStateStore["load"]>>>;
type DreamControlConversation = NonNullable<Awaited<ReturnType<Shape["runtime"]["open"]>>>;
type DreamControlDreamLockResult = Awaited<ReturnType<Shape["acquireDreamLock"]>>;

const DREAM_CONFIG = resolveConfig({
  dataDir: "/data",
  project: { key: "project-key", aliases: { alias: "project-key" } },
  dream: { model: { provider: "test", id: "dream-1" } },
});

const DISABLED_CONFIG = resolveConfig({
  dataDir: "/data",
  project: { key: "project-key" },
});

interface Notification {
  readonly message: string;
  readonly type: "info" | "warning";
}

interface OpenInput {
  readonly config: DualMemConfig;
  readonly projectKey: string;
  readonly model: DreamModelConfig;
  readonly mode?: "full" | "light";
}

function createHarness(overrides: Partial<DreamControlDeps<DreamControlContext>> = {}) {
  const ctx: DreamControlContext = {
    cwd: "/repo",
    sessionManager: { getSessionId: () => "session-1" },
  };
  const notifications: Notification[] = [];
  const notify = vi.fn((_ctx: DreamControlContext, message: string, type: "info" | "warning") => {
    notifications.push({ message, type });
  });
  const resolveCaptureProject = vi.fn(
    async (
      _cwd: string,
      _options: DreamControlProjectOptions,
    ): Promise<DreamControlProject | undefined> => ({ projectKey: "project-key" }),
  );
  const loadJournal = vi.fn(
    async (_dataDir: string, _projectKey: string): Promise<DreamControlJournalEntry | undefined> =>
      undefined,
  );
  const loadState = vi.fn(
    async (_projectKey: string): Promise<DreamControlProjectState | undefined> => undefined,
  );
  const steer = vi.fn(
    async (_projectKey: string, _text: string): Promise<"steered" | "idle" | undefined> =>
      "steered",
  );
  const isRunning = vi.fn(() => false);
  const resetConversation = vi.fn(async (): Promise<boolean> => true);
  const close = vi.fn(async (): Promise<void> => undefined);
  const open = vi.fn(
    async (
      _ctx: DreamControlContext,
      _input: OpenInput,
    ): Promise<DreamControlConversation | undefined> => ({ resetConversation, close }),
  );
  const startManualDream = vi.fn(
    async (
      _ctx: DreamControlContext,
      _runOptions?: {
        readonly previousError?: string;
        readonly request?: string;
        readonly mode?: "full" | "light";
      },
    ): Promise<void> => undefined,
  );
  const releaseDreamLock = vi.fn(async (): Promise<void> => undefined);
  const acquireDreamLock = vi.fn(
    async (_projectKey: string, _sessionId: string): Promise<DreamControlDreamLockResult> => ({
      ok: true,
      release: releaseDreamLock,
    }),
  );
  const beginReset = vi.fn();
  const endReset = vi.fn();
  const hasPendingTrigger = vi.fn(async () => false);
  const ensureConfig = vi.fn(() => DREAM_CONFIG);
  const deps: DreamControlDeps<DreamControlContext> = {
    ensureConfig,
    userConfigPath: "/agent/pi-dual-mem.json",
    resolveCaptureProject,
    loadJournal,
    projectStateStore: { load: loadState },
    runtime: { isRunning, steer, open },
    triggers: { startManualDream, beginReset, endReset, hasPendingTrigger },
    acquireDreamLock,
    notify,
    now: () => new Date("2026-12-24T12:00:00.000Z"),
    coordinatorTtlMs: 60_000,
    ...overrides,
  };
  const actions = createDreamControl(deps);
  return {
    actions,
    ctx,
    notifications,
    mocks: {
      ensureConfig,
      resolveCaptureProject,
      loadJournal,
      loadState,
      steer,
      isRunning,
      resetConversation,
      close,
      open,
      startManualDream,
      acquireDreamLock,
      releaseDreamLock,
      beginReset,
      endReset,
      hasPendingTrigger,
      notify,
    },
  };
}

describe("dream control actions", () => {
  describe("dream (manual run)", () => {
    it("forwards the context and optional request to the trigger starter", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      await actions.dream(ctx);
      expect(mocks.startManualDream).toHaveBeenNthCalledWith(1, ctx, undefined);
      await actions.dream(ctx, { request: "focus on docs" });
      expect(mocks.startManualDream).toHaveBeenNthCalledWith(2, ctx, { request: "focus on docs" });
      expect(mocks.ensureConfig).not.toHaveBeenCalled();
      expect(notifications).toEqual([]);
    });
  });

  it("forwards the light session-end mode to the trigger starter", async () => {
    const { actions, ctx, mocks } = createHarness();
    await actions.dream(ctx, { request: "focus", mode: "light" });
    expect(mocks.startManualDream).toHaveBeenLastCalledWith(ctx, {
      request: "focus",
      mode: "light",
    });
  });
  describe("dreamSay (live steer)", () => {
    it("resolves the project from config keys and returns the runtime steer outcome", async () => {
      const { actions, ctx, mocks } = createHarness();
      await expect(actions.dreamSay(ctx, "tighten the docs")).resolves.toBe("steered");
      expect(mocks.ensureConfig).toHaveBeenCalledTimes(1);
      expect(mocks.resolveCaptureProject).toHaveBeenCalledWith("/repo", {
        projectKey: "project-key",
        aliases: { alias: "project-key" },
      });
      expect(mocks.steer).toHaveBeenCalledWith("project-key", "tighten the docs");

      mocks.steer.mockResolvedValueOnce("idle");
      await expect(actions.dreamSay(ctx, "second")).resolves.toBe("idle");
      mocks.steer.mockResolvedValueOnce(undefined);
      await expect(actions.dreamSay(ctx, "third")).resolves.toBeUndefined();
    });

    it("returns undefined without steering when the project cannot be resolved", async () => {
      const unresolved = createHarness();
      unresolved.mocks.resolveCaptureProject.mockResolvedValueOnce(undefined);
      await expect(unresolved.actions.dreamSay(unresolved.ctx, "hello")).resolves.toBeUndefined();
      expect(unresolved.mocks.steer).not.toHaveBeenCalled();
      expect(unresolved.notifications).toEqual([]);

      const failed = createHarness();
      failed.mocks.resolveCaptureProject.mockRejectedValueOnce(new Error("git unavailable"));
      await expect(failed.actions.dreamSay(failed.ctx, "hello")).resolves.toBeUndefined();
      expect(failed.mocks.steer).not.toHaveBeenCalled();
      expect(failed.notifications).toEqual([]);
    });
  });

  describe("dreamRetry", () => {
    it("warns when the project cannot be resolved", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.resolveCaptureProject.mockResolvedValueOnce(undefined);
      await actions.dreamRetry(ctx);
      expect(notifications).toEqual([
        {
          message: "[pi-dual-mem] Dream could not resolve the current project capture bucket.",
          type: "warning",
        },
      ]);
      expect(mocks.loadJournal).not.toHaveBeenCalled();
      expect(mocks.startManualDream).not.toHaveBeenCalled();
    });

    it("directs to dream-nightly when the journal is missing, unreadable or not failed", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      const expected = {
        message:
          "[pi-dual-mem] No failed dream to retry for this project; use /dual-mem dream-nightly.",
        type: "info",
      };

      await actions.dreamRetry(ctx);
      expect(notifications.at(-1)).toEqual(expected);
      expect(mocks.loadJournal).toHaveBeenLastCalledWith(
        DREAM_CONFIG.dataDir,
        "project-key",
        "light",
      );

      mocks.loadJournal.mockResolvedValueOnce({});
      await actions.dreamRetry(ctx);
      expect(notifications.at(-1)).toEqual(expected);

      mocks.loadJournal.mockResolvedValueOnce({ lastRun: { outcome: "completed" } });
      await actions.dreamRetry(ctx);
      expect(notifications.at(-1)).toEqual(expected);

      mocks.loadJournal.mockRejectedValueOnce(new Error("journal unreadable"));
      await actions.dreamRetry(ctx);
      expect(notifications.at(-1)).toEqual(expected);

      expect(notifications).toHaveLength(4);
      expect(mocks.startManualDream).not.toHaveBeenCalled();
    });

    it("retries failed and skipped runs with the previous error", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();

      mocks.loadJournal.mockResolvedValueOnce({
        lastRun: { outcome: "failed", error: "provider timeout" },
      });
      await actions.dreamRetry(ctx);
      expect(mocks.startManualDream).toHaveBeenLastCalledWith(ctx, {
        previousError: "provider timeout",
      });

      mocks.loadJournal.mockResolvedValueOnce({
        lastRun: { outcome: "skipped", error: "invalid model output" },
      });
      await actions.dreamRetry(ctx);
      expect(mocks.startManualDream).toHaveBeenLastCalledWith(ctx, {
        previousError: "invalid model output",
      });

      mocks.loadJournal.mockResolvedValueOnce({ lastRun: { outcome: "failed" } });
      await actions.dreamRetry(ctx);
      expect(mocks.startManualDream).toHaveBeenLastCalledWith(ctx, {
        previousError: "previous dream failed",
      });

      expect(mocks.startManualDream).toHaveBeenCalledTimes(3);
      expect(notifications).toEqual([]);
    });
    it("retries the last failed run with its original mode", async () => {
      const { actions, ctx, mocks } = createHarness();
      mocks.loadJournal.mockResolvedValueOnce({
        lastRun: { outcome: "failed", error: "timeout", mode: "light" },
      });
      await actions.dreamRetry(ctx);
      expect(mocks.startManualDream).toHaveBeenLastCalledWith(ctx, {
        previousError: "timeout",
        mode: "light",
      });
    });

    it("retries an older failed light run even when the full journal is newer and completed", async () => {
      const { actions, ctx, mocks } = createHarness();
      mocks.loadJournal.mockImplementation(
        async (
          _dataDir: string,
          _projectKey: string,
          mode?: "full" | "light",
        ): Promise<DreamControlJournalEntry | undefined> =>
          mode === "full"
            ? { lastRun: { outcome: "completed", at: "2026-12-24T12:00:00.000Z" } }
            : {
                lastRun: {
                  outcome: "failed",
                  error: "light failure",
                  mode: "light",
                  at: "2026-12-24T11:00:00.000Z",
                },
              },
      );
      await actions.dreamRetry(ctx);
      expect(mocks.startManualDream).toHaveBeenLastCalledWith(ctx, {
        previousError: "light failure",
        mode: "light",
      });
    });
  });

  describe("dreamReset", () => {
    it("warns when the project cannot be resolved", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.resolveCaptureProject.mockRejectedValueOnce(new Error("no git"));
      await actions.dreamReset(ctx);
      expect(notifications).toEqual([
        {
          message: "[pi-dual-mem] Dream could not resolve the current project capture bucket.",
          type: "warning",
        },
      ]);
      expect(mocks.isRunning).not.toHaveBeenCalled();
      expect(mocks.acquireDreamLock).not.toHaveBeenCalled();
      expect(mocks.open).not.toHaveBeenCalled();
    });

    it("refuses while a dream run is active for this project", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.isRunning.mockReturnValue(true);
      await actions.dreamReset(ctx);
      expect(notifications).toEqual([
        {
          message:
            "[pi-dual-mem] A dream run is active for this project; wait for it to finish before /dual-mem dream-reset.",
          type: "warning",
        },
      ]);
      expect(mocks.acquireDreamLock).not.toHaveBeenCalled();
      expect(mocks.open).not.toHaveBeenCalled();
    });

    it("reports disabled with the configured user config path", async () => {
      const { actions, ctx, notifications, mocks } = createHarness({
        ensureConfig: () => DISABLED_CONFIG,
        userConfigPath: "/custom/pi-dual-mem.json",
      });
      await actions.dreamReset(ctx);
      expect(notifications).toEqual([
        {
          message:
            '[pi-dual-mem] Dream is disabled. Set "dream.model": {"provider":"...","id":"..."} in /custom/pi-dual-mem.json to enable it.',
          type: "info",
        },
      ]);
      expect(mocks.acquireDreamLock).not.toHaveBeenCalled();
      expect(mocks.open).not.toHaveBeenCalled();
    });

    it("resets the project conversation and closes the opened runtime", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      await actions.dreamReset(ctx);
      expect(mocks.resolveCaptureProject).toHaveBeenCalledWith("/repo", {
        projectKey: "project-key",
        aliases: { alias: "project-key" },
      });
      expect(mocks.acquireDreamLock).toHaveBeenCalledWith("project-key", "session-1");
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(mocks.loadState).toHaveBeenCalledWith("project-key");
      expect(mocks.open).toHaveBeenNthCalledWith(1, ctx, {
        config: DREAM_CONFIG,
        projectKey: "project-key",
        model: { provider: "test", id: "dream-1" },
        mode: "full",
      });
      expect(mocks.open).toHaveBeenNthCalledWith(2, ctx, {
        config: DREAM_CONFIG,
        projectKey: "project-key",
        model: { provider: "test", id: "dream-1" },
        mode: "light",
      });
      expect(mocks.resetConversation).toHaveBeenCalledTimes(2);
      expect(mocks.close).toHaveBeenCalledTimes(2);
      expect(notifications).toEqual([
        {
          message:
            "[pi-dual-mem] Dream conversation reset for this project. The next dream run starts in a clean conversation.",
          type: "info",
        },
      ]);
    });

    it("refuses reset when a dream trigger is queued and releases the dream lock", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.hasPendingTrigger.mockResolvedValueOnce(true);
      await actions.dreamReset(ctx);
      expect(mocks.beginReset).toHaveBeenCalledWith("project-key");
      expect(mocks.acquireDreamLock).toHaveBeenCalledWith("project-key", "session-1");
      expect(mocks.hasPendingTrigger).toHaveBeenCalledWith("project-key");
      expect(mocks.open).not.toHaveBeenCalled();
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(mocks.endReset).toHaveBeenCalledWith("project-key");
      expect(notifications.at(-1)?.message).toContain("A dream trigger is queued");
    });

    it("warns and stops when another session holds the dream lock", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.acquireDreamLock.mockResolvedValueOnce({
        ok: false,
        message: "Dream is already running in another session.",
        contended: true,
      });
      await actions.dreamReset(ctx);
      expect(mocks.beginReset).toHaveBeenCalledWith("project-key");
      expect(mocks.loadState).not.toHaveBeenCalled();
      expect(mocks.open).not.toHaveBeenCalled();
      expect(mocks.releaseDreamLock).not.toHaveBeenCalled();
      expect(mocks.endReset).toHaveBeenCalledWith("project-key");
      expect(notifications).toEqual([
        {
          message:
            "[pi-dual-mem] A dream run is active for this project; wait for it to finish before /dual-mem dream-reset.",
          type: "warning",
        },
      ]);
    });

    it("reports the lock message when acquisition fails for a non-contention reason", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.acquireDreamLock.mockResolvedValueOnce({
        ok: false,
        message: "Cannot acquire dream lock at /data/dream.lock: EACCES",
      });
      await actions.dreamReset(ctx);
      expect(mocks.open).not.toHaveBeenCalled();
      expect(mocks.releaseDreamLock).not.toHaveBeenCalled();
      expect(mocks.endReset).toHaveBeenCalledWith("project-key");
      expect(notifications).toEqual([
        {
          message: "[pi-dual-mem] Cannot acquire dream lock at /data/dream.lock: EACCES",
          type: "warning",
        },
      ]);
    });

    it("refuses while another session holds a fresh heartbeat at the TTL boundary", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.loadState.mockResolvedValueOnce({
        active: { sessionId: "other-session", heartbeatAt: "2026-12-24T11:59:00.000Z" },
      });
      await actions.dreamReset(ctx);
      expect(mocks.open).not.toHaveBeenCalled();
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(notifications).toEqual([
        {
          message:
            "[pi-dual-mem] Dream is active or coordinated by another session (other-session); /dual-mem dream-reset is refused while a dream run may be in flight.",
          type: "warning",
        },
      ]);

      const customTtl = createHarness({ coordinatorTtlMs: 120_000 });
      customTtl.mocks.loadState.mockResolvedValueOnce({
        active: { sessionId: "other-session", heartbeatAt: "2026-12-24T11:58:00.000Z" },
      });
      await customTtl.actions.dreamReset(customTtl.ctx);
      expect(customTtl.mocks.open).not.toHaveBeenCalled();
      expect(customTtl.mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(customTtl.notifications.at(-1)?.message).toContain("(other-session)");
    });

    it("allows reset when the other session heartbeat is stale", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.loadState.mockResolvedValueOnce({
        active: { sessionId: "other-session", heartbeatAt: "2026-12-24T11:58:59.999Z" },
      });
      await actions.dreamReset(ctx);
      expect(mocks.open).toHaveBeenCalledTimes(2);
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(notifications.at(-1)).toEqual({
        message:
          "[pi-dual-mem] Dream conversation reset for this project. The next dream run starts in a clean conversation.",
        type: "info",
      });
    });

    it("allows reset when the fresh active heartbeat belongs to this session", async () => {
      const { actions, ctx, mocks } = createHarness();
      mocks.loadState.mockResolvedValueOnce({
        active: { sessionId: "session-1", heartbeatAt: "2026-12-24T11:59:30.000Z" },
      });
      await actions.dreamReset(ctx);
      expect(mocks.open).toHaveBeenCalledTimes(2);
      expect(mocks.resetConversation).toHaveBeenCalledTimes(2);
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
    });

    it("ignores an empty active session id in project state", async () => {
      const { actions, ctx, mocks } = createHarness();
      mocks.loadState.mockResolvedValueOnce({
        active: { sessionId: "", heartbeatAt: "2026-12-24T11:59:30.000Z" },
      });
      await actions.dreamReset(ctx);
      expect(mocks.open).toHaveBeenCalledTimes(2);
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
    });

    it("treats an unreadable project state as no active run", async () => {
      const { actions, ctx, mocks } = createHarness();
      mocks.loadState.mockRejectedValueOnce(new Error("state unreadable"));
      await actions.dreamReset(ctx);
      expect(mocks.open).toHaveBeenCalledTimes(2);
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
    });

    it("reports when there is no conversation to reset", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.resetConversation.mockResolvedValue(false);
      await actions.dreamReset(ctx);
      expect(mocks.close).toHaveBeenCalledTimes(2);
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(notifications).toEqual([
        {
          message:
            "[pi-dual-mem] No dream conversation exists for this project yet; nothing to reset.",
          type: "info",
        },
      ]);
    });

    it("warns when the runtime cannot reset conversations and still closes it", async () => {
      const closeOnly = createHarness();
      const runtimeClose = vi.fn(async (): Promise<void> => undefined);
      closeOnly.mocks.open.mockResolvedValue({ close: runtimeClose });
      await closeOnly.actions.dreamReset(closeOnly.ctx);
      expect(runtimeClose).toHaveBeenCalledTimes(2);
      expect(closeOnly.mocks.resetConversation).not.toHaveBeenCalled();
      expect(closeOnly.mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(closeOnly.notifications).toEqual([
        {
          message: "[pi-dual-mem] Dream runtime does not support conversation reset.",
          type: "warning",
        },
      ]);

      const missing = createHarness();
      missing.mocks.open.mockResolvedValue(undefined);
      await missing.actions.dreamReset(missing.ctx);
      expect(missing.mocks.resetConversation).not.toHaveBeenCalled();
      expect(missing.mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(missing.notifications).toEqual([
        {
          message: "[pi-dual-mem] Dream runtime does not support conversation reset.",
          type: "warning",
        },
      ]);
    });

    it("warns when conversation reset fails and always closes the runtime", async () => {
      const rejected = createHarness();
      rejected.mocks.resetConversation.mockRejectedValueOnce(new Error("reset boom"));
      await rejected.actions.dreamReset(rejected.ctx);
      expect(rejected.mocks.close).toHaveBeenCalledTimes(2);
      expect(rejected.mocks.open).toHaveBeenCalledTimes(2);
      expect(rejected.mocks.resetConversation).toHaveBeenCalledTimes(2);
      expect(rejected.mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(rejected.notifications).toEqual([
        { message: "[pi-dual-mem] Dream reset failed: reset boom", type: "warning" },
      ]);

      const raw = createHarness();
      raw.mocks.resetConversation.mockRejectedValueOnce("plain failure");
      await raw.actions.dreamReset(raw.ctx);
      expect(raw.mocks.close).toHaveBeenCalledTimes(2);
      expect(raw.mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(raw.notifications).toEqual([
        { message: "[pi-dual-mem] Dream reset failed: plain failure", type: "warning" },
      ]);
    });

    it("warns when opening the runtime fails", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.open.mockRejectedValueOnce(new Error("durable unavailable"));
      await actions.dreamReset(ctx);
      expect(mocks.open).toHaveBeenCalledTimes(2);
      expect(mocks.resetConversation).toHaveBeenCalledTimes(1);
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(notifications).toEqual([
        { message: "[pi-dual-mem] Dream reset failed: durable unavailable", type: "warning" },
      ]);
    });

    it("swallows runtime close failures after a successful reset", async () => {
      const { actions, ctx, notifications, mocks } = createHarness();
      mocks.close.mockRejectedValueOnce(new Error("close failed"));
      await actions.dreamReset(ctx);
      expect(mocks.releaseDreamLock).toHaveBeenCalledTimes(1);
      expect(notifications).toEqual([
        {
          message:
            "[pi-dual-mem] Dream conversation reset for this project. The next dream run starts in a clean conversation.",
          type: "info",
        },
      ]);
    });
  });
});
