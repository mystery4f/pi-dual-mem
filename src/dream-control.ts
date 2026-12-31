/**
 * Dream control module: the four dream lifecycle command actions behind one
 * small interface. The extension assembly passes settings, stores, the dream
 * runtime and UI callbacks explicitly; this module neither imports pi core nor
 * reads settings files.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { DreamModelConfig, DualMemConfig } from "./config.js";
import type { DreamRunMode } from "./dream-mode.js";
import { activeDreamSession } from "./dream-state.js";

/** Minimal command context the actions need; pi's context satisfies it structurally. */
export interface DreamControlContext {
  readonly cwd: string;
  readonly sessionManager: {
    getSessionId(): string;
  };
}

/** Module-private input shapes; callers derive one from `DreamControlDeps` when they need to name it. */
interface DreamControlRunOptions {
  readonly request?: string;
  readonly mode?: DreamRunMode;
}

interface DreamControlProjectOptions {
  readonly projectKey: string | undefined;
  readonly aliases: Readonly<Record<string, string>>;
}

interface DreamControlProject {
  readonly projectKey: string;
}

interface DreamControlProjectState {
  readonly active?: {
    readonly sessionId: string;
    readonly heartbeatAt: string;
  };
}

interface DreamControlJournalEntry {
  readonly lastRun?: {
    readonly outcome: "completed" | "failed" | "skipped";
    readonly at?: string;
    readonly error?: string;
    readonly skipReason?: string;
    readonly mode?: DreamRunMode;
  };
}

interface DreamControlConversation {
  resetConversation?(): Promise<boolean>;
  close?(): Promise<void>;
}

interface DreamControlRuntime<Ctx extends DreamControlContext> {
  isRunning(): boolean;
  steer(projectKey: string, text: string): Promise<"steered" | "idle" | undefined>;
  open(
    ctx: Ctx,
    input: {
      readonly config: DualMemConfig;
      readonly projectKey: string;
      readonly model: DreamModelConfig;
      readonly mode?: DreamRunMode;
    },
  ): Promise<DreamControlConversation | undefined>;
}

interface DreamControlTriggers<Ctx extends DreamControlContext> {
  startManualDream(
    ctx: Ctx,
    runOptions?: {
      readonly previousError?: string;
      readonly request?: string;
      readonly mode?: DreamRunMode;
    },
  ): Promise<void>;
  beginReset(projectKey: string): void;
  endReset(projectKey: string): void;
  hasPendingTrigger(projectKey: string): Promise<boolean>;
}

type DreamControlDreamLockResult =
  | { readonly ok: true; release(): Promise<void> }
  | { readonly ok: false; readonly message: string; readonly contended?: boolean };

/** Everything the dream control module needs from the extension wiring. */
export interface DreamControlDeps<Ctx extends DreamControlContext> {
  /** Resolve the current settings; this module never loads settings itself. */
  readonly ensureConfig: () => DualMemConfig;
  /** User config path shown when dreaming is disabled. */
  readonly userConfigPath: string;
  readonly resolveCaptureProject: (
    cwd: string,
    options: DreamControlProjectOptions,
  ) => Promise<DreamControlProject | undefined>;
  readonly loadJournal: (
    dataDir: string,
    projectKey: string,
    mode?: DreamRunMode,
  ) => Promise<DreamControlJournalEntry | undefined>;
  readonly projectStateStore: {
    load(projectKey: string): Promise<DreamControlProjectState | undefined>;
  };
  readonly runtime: DreamControlRuntime<Ctx>;
  readonly triggers: DreamControlTriggers<Ctx>;
  readonly acquireDreamLock: (
    projectKey: string,
    sessionId: string,
  ) => Promise<DreamControlDreamLockResult>;
  readonly notify: (ctx: Ctx, message: string, type: "info" | "warning") => void;
  readonly now: () => Date;
  readonly coordinatorTtlMs: number;
}

/** The four `/dual-mem` dream lifecycle actions the command layer calls. */
export interface DreamControlActions<Ctx extends DreamControlContext> {
  readonly dream: (ctx: Ctx, runOptions?: DreamControlRunOptions) => Promise<void>;
  readonly dreamSay: (ctx: Ctx, text: string) => Promise<"steered" | "idle" | undefined>;
  readonly dreamRetry: (ctx: Ctx) => Promise<void>;
  readonly dreamReset: (ctx: Ctx) => Promise<void>;
}

export function createDreamControl<Ctx extends DreamControlContext>(
  deps: DreamControlDeps<Ctx>,
): DreamControlActions<Ctx> {
  const resolveProject = async (
    ctx: Ctx,
    active: DualMemConfig,
  ): Promise<DreamControlProject | undefined> => {
    try {
      return await deps.resolveCaptureProject(ctx.cwd, {
        projectKey: active.projectKey,
        aliases: active.projectAliases,
      });
    } catch {
      return undefined;
    }
  };

  return {
    dream: async (ctx, runOptions) => {
      await deps.triggers.startManualDream(ctx, runOptions);
    },
    dreamSay: async (ctx, text) => {
      const active = deps.ensureConfig();
      const project = await resolveProject(ctx, active);
      if (project === undefined) return undefined;
      return await deps.runtime.steer(project.projectKey, text);
    },
    dreamRetry: async (ctx) => {
      const active = deps.ensureConfig();
      const project = await resolveProject(ctx, active);
      if (project === undefined) {
        deps.notify(
          ctx,
          "[pi-dual-mem] Dream could not resolve the current project capture bucket.",
          "warning",
        );
        return;
      }
      const journals = await Promise.all([
        deps.loadJournal(active.dataDir, project.projectKey, "full").catch(() => undefined),
        deps.loadJournal(active.dataDir, project.projectKey, "light").catch(() => undefined),
      ]);
      const retryableRuns = journals
        .map((journal) => journal?.lastRun)
        .filter(
          (run): run is NonNullable<DreamControlJournalEntry["lastRun"]> =>
            run !== undefined &&
            (run.outcome === "failed" ||
              (run.outcome === "skipped" && run.skipReason === undefined)),
        );
      const runTime = (value: string | undefined): number => {
        const parsed = value === undefined ? Number.NaN : Date.parse(value);
        return Number.isFinite(parsed) ? parsed : 0;
      };
      const lastRun = retryableRuns.sort((left, right) => runTime(right.at) - runTime(left.at))[0];
      if (lastRun === undefined) {
        deps.notify(
          ctx,
          "[pi-dual-mem] No failed dream to retry for this project; use /dual-mem dream-nightly.",
          "info",
        );
        return;
      }
      await deps.triggers.startManualDream(ctx, {
        previousError: lastRun.error ?? "previous dream failed",
        ...(lastRun.mode === undefined ? {} : { mode: lastRun.mode }),
      });
    },
    dreamReset: async (ctx) => {
      const active = deps.ensureConfig();
      const project = await resolveProject(ctx, active);
      if (project === undefined) {
        deps.notify(
          ctx,
          "[pi-dual-mem] Dream could not resolve the current project capture bucket.",
          "warning",
        );
        return;
      }
      if (deps.runtime.isRunning()) {
        deps.notify(
          ctx,
          "[pi-dual-mem] A dream run is active for this project; wait for it to finish before /dual-mem dream-reset.",
          "warning",
        );
        return;
      }
      const model = active.dream?.model ?? null;
      if (model === null) {
        deps.notify(
          ctx,
          `[pi-dual-mem] Dream is disabled. Set "dream.model": {"provider":"...","id":"..."} in ${deps.userConfigPath} to enable it.`,
          "info",
        );
        return;
      }
      deps.triggers.beginReset(project.projectKey);
      try {
        const lock = await deps.acquireDreamLock(
          project.projectKey,
          ctx.sessionManager.getSessionId(),
        );
        if (!lock.ok) {
          deps.notify(
            ctx,
            lock.contended === true
              ? "[pi-dual-mem] A dream run is active for this project; wait for it to finish before /dual-mem dream-reset."
              : `[pi-dual-mem] ${lock.message}`,
            "warning",
          );
          return;
        }
        try {
          const state = await deps.projectStateStore
            .load(project.projectKey)
            .catch(() => undefined);
          // activeDreamSession ignores an empty sessionId; a missing id is not a live owner.
          const activeSession = activeDreamSession(state, {
            now: deps.now(),
            ttlMs: deps.coordinatorTtlMs,
            excludeSessionId: ctx.sessionManager.getSessionId(),
          });
          if (activeSession !== undefined) {
            deps.notify(
              ctx,
              `[pi-dual-mem] Dream is active or coordinated by another session (${activeSession}); /dual-mem dream-reset is refused while a dream run may be in flight.`,
              "warning",
            );
            return;
          }
          if (deps.runtime.isRunning()) {
            deps.notify(
              ctx,
              "[pi-dual-mem] A dream run is active for this project; wait for it to finish before /dual-mem dream-reset.",
              "warning",
            );
            return;
          }
          const pendingTrigger = await deps.triggers
            .hasPendingTrigger(project.projectKey)
            .catch(() => false);
          if (pendingTrigger) {
            deps.notify(
              ctx,
              "[pi-dual-mem] A dream trigger is queued for this project; wait for it to start or finish before /dual-mem dream-reset.",
              "warning",
            );
            return;
          }
          let supported = false;
          let hadConversation = false;
          let failure: unknown;
          for (const mode of ["full", "light"] as const) {
            try {
              const openedRuntime: DreamControlConversation | undefined = await deps.runtime.open(
                ctx,
                {
                  config: active,
                  projectKey: project.projectKey,
                  model,
                  mode,
                },
              );
              try {
                if (openedRuntime?.resetConversation === undefined) continue;
                supported = true;
                if (await openedRuntime.resetConversation()) hadConversation = true;
              } finally {
                if (openedRuntime?.close !== undefined)
                  await openedRuntime.close().catch(() => undefined);
              }
            } catch (error) {
              failure ??= error;
            }
          }
          if (failure !== undefined) {
            deps.notify(
              ctx,
              `[pi-dual-mem] Dream reset failed: ${failure instanceof Error ? failure.message : String(failure)}`,
              "warning",
            );
            return;
          }
          if (!supported) {
            deps.notify(
              ctx,
              "[pi-dual-mem] Dream runtime does not support conversation reset.",
              "warning",
            );
            return;
          }
          deps.notify(
            ctx,
            hadConversation
              ? "[pi-dual-mem] Dream conversation reset for this project. The next dream run starts in a clean conversation."
              : "[pi-dual-mem] No dream conversation exists for this project yet; nothing to reset.",
            "info",
          );
        } finally {
          await lock.release().catch(() => undefined);
        }
      } finally {
        deps.triggers.endReset(project.projectKey);
      }
    },
  };
}
