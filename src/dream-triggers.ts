/**
 * Dream triggers and coordinator wiring: the single leader gate, the
 * project coordinator lease lifecycle, pending trigger dispatch, the nightly
 * and session-end schedulers, and the manual dream starter.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveCaptureProject } from "./capture-observation.js";
import { type DualMemConfig, userConfigPath } from "./config.js";
import type {
  DreamProjectActivityStore,
  DreamRerunRequest,
  DreamRerunRequestStore,
} from "./dream-activity.js";
import {
  DREAM_COORDINATOR_HEARTBEAT_MS,
  DREAM_COORDINATOR_RETRY_MS,
  DREAM_COORDINATOR_TTL_MS,
  DREAM_LEASE_LOST_MESSAGE,
  DreamCoordinator,
  type DreamCoordinatorStore,
} from "./dream-coordinator.js";
import { planPendingTrigger } from "./dream-dispatch.js";
import type { DreamRunMode } from "./dream-mode.js";
import {
  applyNightlyOutcome,
  type DreamInputStats,
  NightlyDreamScheduler,
  type NightlyScheduleState,
  type NightlyScheduleStore,
} from "./dream-nightly.js";
import type { DreamLockedResult, DreamRuntime } from "./dream-runtime.js";
import {
  applySessionEndOutcome,
  DREAM_SESSION_END_DEBOUNCE_MS,
  DREAM_SESSION_END_MIN_INTERVAL_MS,
  SessionEndDreamScheduler,
  type SessionEndDreamStateStore,
  type SessionEndSignal,
} from "./dream-session-end.js";
import type {
  DreamManualRequest,
  DreamManualRequestStore,
  DreamProjectStateStore,
} from "./dream-state.js";
import { resolveActiveDomains } from "./session-domains.js";
import type { SharedDreamState } from "./shared-dream-state.js";

export { DREAM_LEASE_LOST_MESSAGE };

export interface LeaderGate {
  readonly holdsLease: (projectKey: string) => boolean;
  readonly requireLeader: (projectKey: string) => DreamCoordinator;
  readonly assertLeadership: (projectKey: string) => Promise<DreamCoordinator>;
}

/**
 * The one place a leader check happens: `requireLeader` throws the existing
 * lease-lost message, `holdsLease` answers silently for guards.
 */
export function createLeaderGate(getCoordinator: () => DreamCoordinator | undefined): LeaderGate {
  const requireLeader = (projectKey: string): DreamCoordinator => {
    const coordinator = getCoordinator();
    if (
      coordinator === undefined ||
      coordinator.projectKey !== projectKey ||
      !coordinator.isLeader()
    ) {
      throw new Error(DREAM_LEASE_LOST_MESSAGE);
    }
    return coordinator;
  };
  return {
    holdsLease: (projectKey) => {
      const coordinator = getCoordinator();
      return (
        coordinator !== undefined && coordinator.projectKey === projectKey && coordinator.isLeader()
      );
    },
    requireLeader,
    assertLeadership: async (projectKey) => {
      const coordinator = requireLeader(projectKey);
      await coordinator.assertLeadership();
      return coordinator;
    },
  };
}

export interface DreamTriggerDeps {
  readonly gate: LeaderGate;
  readonly runtime: DreamRuntime;
  readonly sharedState: SharedDreamState;
  readonly coordinatorStore: DreamCoordinatorStore;
  readonly projectStateStore: DreamProjectStateStore;
  readonly manualRequestStore: DreamManualRequestStore;
  readonly nightlyStore: NightlyScheduleStore;
  readonly sessionEndStore: SessionEndDreamStateStore;
  readonly activityStore: DreamProjectActivityStore;
  readonly rerunStore: DreamRerunRequestStore;
  readonly agentDir: string;
  readonly ensureConfig: () => DualMemConfig;
  readonly sessionDomains: () => readonly string[] | undefined;
  readonly resolveCurrentProject: (
    ctx: ExtensionContext,
  ) => Promise<{ projectKey: string; root: string } | undefined>;
  readonly readNightlyStats: (
    ctx: ExtensionContext,
    projectKey: string,
  ) => Promise<DreamInputStats>;
  readonly readSessionEndActivity: (
    ctx: ExtensionContext,
    projectKey: string,
  ) => Promise<{ activityKey: string; captureCount: number }>;
  readonly readSessionEndSignal: (
    ctx: ExtensionContext,
    projectKey: string,
  ) => Promise<SessionEndSignal | undefined>;
  readonly trackBackground: (promise: Promise<unknown>) => void;
  readonly onSchedulerError?: (error: unknown) => void;
  readonly now?: () => Date;
  readonly coordinatorTtlMs?: number;
  readonly coordinatorHeartbeatMs?: number;
  readonly coordinatorRetryMs?: number;
  readonly sessionEndDebounceMs?: number;
  readonly sessionEndMinIntervalMs?: number;
  readonly sessionEndPollMs?: number;
  readonly nightlyPollMs?: number;
}

export interface ManualDreamRunOptions {
  readonly previousError?: string;
  readonly request?: string;
  readonly mode?: DreamRunMode;
}

export interface DreamTriggers {
  readonly gate: LeaderGate;
  coordinator(): DreamCoordinator | undefined;
  coordinatorProjectKey(): string | undefined;
  ensureCoordinator(ctx: ExtensionContext, projectKey: string): Promise<DreamCoordinator>;
  beginReset(projectKey: string): void;
  endReset(projectKey: string): void;
  hasPendingTrigger(projectKey: string): Promise<boolean>;
  stopCoordinator(): Promise<void>;
  beforeAgentStart(ctx: ExtensionContext): Promise<void>;
  cancelSessionEnd(): void;
  noteAgentSettled(ctx: ExtensionContext): void;
  startManualDream(ctx: ExtensionContext, runOptions?: ManualDreamRunOptions): Promise<void>;
  stopSchedulersAndDrain(): Promise<void>;
  onConfigChanged(): Promise<void>;
}

export function createDreamTriggers(deps: DreamTriggerDeps): DreamTriggers {
  let nightlyContext: ExtensionContext | undefined;
  let coordinator: DreamCoordinator | undefined;
  let coordinatorProjectKey: string | undefined;
  type DispatchState = "idle" | "dispatching" | "shutting-down";
  let dispatchState: DispatchState = "idle";
  let dispatchPromise: Promise<void> | undefined;
  let dispatchAgain = false;
  let configCache: DualMemConfig | undefined;
  const isShuttingDown = (): boolean => dispatchState === "shutting-down";
  const getConfig = (): DualMemConfig => {
    configCache ??= deps.ensureConfig();
    return configCache;
  };
  let overlapRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastContext: ExtensionContext | undefined;
  let coordinatorDataDir: string | undefined;
  const currentDate = (): Date => deps.now?.() ?? new Date();
  const gate = deps.gate;
  const resetProjects = new Set<string>();

  const restoreTriggerClaims = async (
    manualRequest: DreamManualRequest | undefined,
    rerunRequest: DreamRerunRequest | undefined,
  ): Promise<void> => {
    if (manualRequest !== undefined) {
      await deps.manualRequestStore.restore(manualRequest).catch(() => undefined);
    }
    if (rerunRequest !== undefined) {
      await deps.rerunStore.restore(rerunRequest).catch(() => undefined);
    }
  };

  const applySessionEndTriggerOutcome = async (
    projectKey: string,
    preActivityKey: string | undefined,
    result: DreamLockedResult,
    finishedAt: Date,
  ): Promise<void> => {
    if (result.cancelled === true) return;
    await deps.sessionEndStore
      .update(
        projectKey,
        (current) =>
          applySessionEndOutcome(current, projectKey, preActivityKey, result, finishedAt) ??
          current,
      )
      .catch(() => undefined);
  };

  const applyNightlyTriggerOutcome = async (
    projectKey: string,
    at: string,
    result: DreamLockedResult,
    finishedAt: Date,
  ): Promise<void> => {
    if (result.cancelled === true) return;
    const existing = await deps.nightlyStore.load(projectKey).catch(() => undefined);
    if (existing === undefined) return;
    if (result.ok) {
      await deps.nightlyStore
        .update(projectKey, (latest) => {
          const base: NightlyScheduleState = latest ?? existing;
          return applyNightlyOutcome(base, at, finishedAt, {
            kind: "success",
            fingerprint: result.fingerprint ?? base.lastFingerprint ?? "",
            ...(result.reportPath === undefined ? {} : { reportPath: result.reportPath }),
          });
        })
        .catch(() => undefined);
      return;
    }
    await deps.nightlyStore
      .update(projectKey, (latest) => {
        const base: NightlyScheduleState = latest ?? existing;
        return applyNightlyOutcome(base, at, finishedAt, {
          kind: "failure",
          error: result.error ?? "nightly dream failed",
        });
      })
      .catch(() => undefined);
  };

  const stopSchedulerLeadership = (interruptActive: boolean): void => {
    nightlyContext = undefined;
    sessionEndScheduler.stop();
    nightlyScheduler.stop();
    if (!interruptActive) return;
    deps.runtime.interruptActive();
  };

  const nightlyScheduler = new NightlyDreamScheduler({
    store: deps.nightlyStore,
    getConfig,
    getContext: () => nightlyContext,
    getProject: deps.resolveCurrentProject,
    analyze: deps.readNightlyStats,
    canWriteState: () =>
      coordinatorProjectKey !== undefined && gate.holdsLease(coordinatorProjectKey),
    rerunStore: deps.rerunStore,
    onTrigger: () => {
      const ctx = nightlyContext;
      if (ctx !== undefined) void processPendingTriggers(ctx).catch(() => undefined);
    },
    onError: (error) => {
      deps.onSchedulerError?.(error);
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.nightlyPollMs === undefined ? {} : { pollMs: deps.nightlyPollMs }),
  });
  const sessionEndScheduler = new SessionEndDreamScheduler({
    store: deps.sessionEndStore,
    getConfig,
    getProject: deps.resolveCurrentProject,
    analyze: deps.readSessionEndActivity,
    readSignal: deps.readSessionEndSignal,
    canWriteState: () =>
      coordinatorProjectKey !== undefined && gate.holdsLease(coordinatorProjectKey),
    activityStore: deps.activityStore,
    rerunStore: deps.rerunStore,
    onTrigger: () => {
      const ctx = nightlyContext;
      if (ctx !== undefined) void processPendingTriggers(ctx).catch(() => undefined);
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.sessionEndDebounceMs === undefined ? {} : { debounceMs: deps.sessionEndDebounceMs }),
    ...(deps.sessionEndMinIntervalMs === undefined
      ? {}
      : { minIntervalMs: deps.sessionEndMinIntervalMs }),
    ...(deps.sessionEndPollMs === undefined ? {} : { pollMs: deps.sessionEndPollMs }),
  });

  const clearOverlapRetry = (): void => {
    if (overlapRetryTimer === undefined) return;
    clearTimeout(overlapRetryTimer);
    overlapRetryTimer = undefined;
  };

  const scheduleOverlapRetry = (
    ctx: ExtensionContext,
    projectKey: string,
    delayOverrideMs?: number,
  ): void => {
    if (isShuttingDown() || overlapRetryTimer !== undefined) return;
    const delay = Math.max(
      100,
      delayOverrideMs ?? deps.coordinatorRetryMs ?? DREAM_COORDINATOR_RETRY_MS,
    );
    overlapRetryTimer = setTimeout(() => {
      overlapRetryTimer = undefined;
      if (isShuttingDown()) return;
      if (!gate.holdsLease(projectKey)) return;
      void processPendingTriggers(ctx).catch(() => undefined);
    }, delay);
    overlapRetryTimer.unref?.();
  };

  const ensureCoordinator = async (
    ctx: ExtensionContext,
    projectKey: string,
  ): Promise<DreamCoordinator> => {
    if (dispatchState === "shutting-down") dispatchState = "idle";
    lastContext = ctx;
    const dataDir = getConfig().dataDir;
    if (
      coordinator !== undefined &&
      coordinatorProjectKey === projectKey &&
      coordinatorDataDir === dataDir
    ) {
      return coordinator;
    }
    if (coordinator !== undefined) {
      const previous = coordinator;
      coordinator = undefined;
      coordinatorProjectKey = undefined;
      coordinatorDataDir = undefined;
      await previous.stop();
    }
    const created = new DreamCoordinator({
      store: deps.coordinatorStore,
      projectKey,
      sessionId: ctx.sessionManager.getSessionId(),
      ...(deps.now === undefined ? {} : { now: deps.now }),
      ttlMs: deps.coordinatorTtlMs ?? DREAM_COORDINATOR_TTL_MS,
      heartbeatMs: deps.coordinatorHeartbeatMs ?? DREAM_COORDINATOR_HEARTBEAT_MS,
      retryMs: deps.coordinatorRetryMs ?? DREAM_COORDINATOR_RETRY_MS,
      onBecomeLeader: async () => {
        await activateLeadership(ctx, projectKey);
      },
      onHeartbeat: () => {
        if (isShuttingDown()) return;
        deps.runtime.enqueueHeartbeat();
        if (!resetProjects.has(projectKey)) void processPendingTriggers(ctx).catch(() => undefined);
      },
      onLeadershipEnded: (reason) => {
        clearOverlapRetry();
        stopSchedulerLeadership(reason === "lost");
      },
    });
    coordinator = created;
    coordinatorProjectKey = projectKey;
    coordinatorDataDir = dataDir;
    return created;
  };

  const activateLeadership = async (ctx: ExtensionContext, projectKey: string): Promise<void> => {
    if (isShuttingDown() || resetProjects.has(projectKey)) return;
    lastContext = ctx;
    nightlyContext = ctx;
    nightlyScheduler.start(ctx);
    void deps.sharedState.load(projectKey).catch(() => undefined);
    await sessionEndScheduler.prepare(ctx).catch(() => undefined);
    void processPendingTriggers(ctx).catch(() => undefined);
  };

  const onConfigChanged = async (): Promise<void> => {
    configCache = undefined;
    void sessionEndScheduler.refreshConfig().catch(() => undefined);
    const ctx = lastContext;
    if (ctx === undefined || isShuttingDown()) return;
    const active = getConfig();
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: active.projectKey,
      aliases: active.projectAliases,
    }).catch(() => undefined);
    if (captureProject === undefined) return;
    const sameCoordinator =
      coordinator !== undefined &&
      coordinatorProjectKey === captureProject.projectKey &&
      coordinatorDataDir === active.dataDir;
    if (sameCoordinator) {
      if (gate.holdsLease(captureProject.projectKey)) {
        await sessionEndScheduler.prepare(ctx).catch(() => undefined);
      }
      return;
    }
    if (coordinator !== undefined) {
      const previous = coordinator;
      coordinator = undefined;
      coordinatorProjectKey = undefined;
      coordinatorDataDir = undefined;
      await previous.stop();
    }
    const next = await ensureCoordinator(ctx, captureProject.projectKey);
    await next.start();
  };

  const runPendingTriggers = async (ctx: ExtensionContext): Promise<boolean> => {
    if (isShuttingDown() || deps.runtime.isRunning()) return false;
    const active = getConfig();
    const model = active.dream?.model ?? null;
    if (model === null) return false;
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: active.projectKey,
      aliases: active.projectAliases,
    }).catch(() => undefined);
    if (captureProject === undefined) return false;
    const projectKey = captureProject.projectKey;
    if (resetProjects.has(projectKey) || !gate.holdsLease(projectKey)) return false;
    const now = currentDate();
    const [manualPeek, rerunPeek] = await Promise.all([
      deps.manualRequestStore.load(projectKey).catch(() => undefined),
      deps.rerunStore.load(projectKey).catch(() => undefined),
    ]);
    if (manualPeek === undefined && rerunPeek === undefined) return false;

    const [marker, sessionEndState, nightlyState] = await Promise.all([
      deps.activityStore.load(projectKey).catch(() => undefined),
      deps.sessionEndStore.load(projectKey).catch(() => undefined),
      active.dream?.nightly?.enabled === true
        ? deps.nightlyStore.load(projectKey).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    const plan = planPendingTrigger({
      manual: manualPeek,
      rerun: rerunPeek,
      marker,
      sessionEndState,
      nightlyState,
      config: active,
      now,
      runtimeBusy: false,
      debounceMs: deps.sessionEndDebounceMs ?? DREAM_SESSION_END_DEBOUNCE_MS,
      minIntervalMs: deps.sessionEndMinIntervalMs ?? DREAM_SESSION_END_MIN_INTERVAL_MS,
      wallNowMs: Date.now(),
    });
    if (plan.discardRerun) await deps.rerunStore.take(projectKey).catch(() => undefined);
    if (plan.action !== "run") {
      if (plan.retryAfter !== undefined && plan.retryAfter > 0) {
        scheduleOverlapRetry(ctx, projectKey, plan.retryAfter);
      }
      return false;
    }

    const manualRequest = plan.claims.manual
      ? await deps.manualRequestStore.claim(projectKey).catch(() => undefined)
      : undefined;
    const rerunRequest = plan.claims.rerun
      ? await deps.rerunStore.take(projectKey).catch(() => undefined)
      : undefined;
    if (
      (plan.claims.manual && manualRequest === undefined) ||
      (plan.claims.rerun && rerunRequest === undefined)
    ) {
      await restoreTriggerClaims(manualRequest, rerunRequest);
      return false;
    }
    if (isShuttingDown() || !gate.holdsLease(projectKey) || deps.runtime.isRunning()) {
      await restoreTriggerClaims(manualRequest, rerunRequest);
      return false;
    }

    const sessionEndReason = plan.reasons.includes("session-end");
    const nightlyReason = plan.reasons.includes("nightly");
    const preActivityKey = sessionEndReason ? marker?.activityKey : undefined;
    const nightlyAt = nightlyReason ? active.dream?.nightly?.at : undefined;
    const previousError = plan.previousError ?? manualRequest?.previousError;
    const started = deps.runtime.startLocked(ctx, {
      projectKey,
      projectRoot: captureProject.root,
      config: active,
      ...(manualRequest?.domains === undefined ? {} : { sessionDomains: manualRequest.domains }),
      ...(previousError === undefined ? {} : { previousError }),
      ...(manualRequest?.request === undefined ? {} : { request: manualRequest.request }),
      mode: plan.mode,
    });
    if (!started.started) {
      await restoreTriggerClaims(manualRequest, rerunRequest);
      return false;
    }
    if (manualRequest !== undefined) {
      ctx.ui.notify(`[pi-dual-mem] Dream started using ${model.provider}/${model.id}.`, "info");
    }
    let overlapped = false;
    deps.trackBackground(
      started.promise
        .then(async (result) => {
          if (result.overlap === true) {
            overlapped = true;
            await restoreTriggerClaims(manualRequest, rerunRequest);
            if (result.overlapReason === "lock") scheduleOverlapRetry(ctx, projectKey);
            return;
          }
          if (!gate.holdsLease(projectKey)) {
            await restoreTriggerClaims(manualRequest, rerunRequest);
            return;
          }
          const finishedAt = currentDate();
          if (sessionEndReason) {
            await applySessionEndTriggerOutcome(projectKey, preActivityKey, result, finishedAt);
          }
          if (nightlyReason && nightlyAt !== undefined) {
            await applyNightlyTriggerOutcome(projectKey, nightlyAt, result, finishedAt);
          }
          if (manualRequest !== undefined && !result.ok && result.cancelled !== true) {
            ctx.ui.notify(
              `[pi-dual-mem] Dream failed: ${result.error ?? "unknown error"}`,
              "warning",
            );
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (!overlapped && !isShuttingDown() && gate.holdsLease(projectKey)) {
            void processPendingTriggers(ctx);
          }
        }),
    );
    return true;
  };

  const processPendingTriggers = (ctx: ExtensionContext): Promise<void> => {
    if (isShuttingDown()) return Promise.resolve();
    if (dispatchState === "dispatching") {
      dispatchAgain = true;
      return dispatchPromise ?? Promise.resolve();
    }
    dispatchState = "dispatching";
    const run = (async () => {
      try {
        do {
          dispatchAgain = false;
          const started = await runPendingTriggers(ctx);
          if (started) break;
        } while (dispatchAgain);
      } finally {
        dispatchState = isShuttingDown() ? "shutting-down" : "idle";
        dispatchPromise = undefined;
      }
    })().catch(() => undefined);
    dispatchPromise = run;
    deps.trackBackground(run);
    return run;
  };

  const startManualDream = async (
    ctx: ExtensionContext,
    runOptions: ManualDreamRunOptions = {},
  ): Promise<void> => {
    if (isShuttingDown()) return;
    const active = getConfig();
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: active.projectKey,
      aliases: active.projectAliases,
    }).catch(() => undefined);
    if (captureProject === undefined) {
      ctx.ui.notify(
        "[pi-dual-mem] Dream could not resolve the current project capture bucket.",
        "warning",
      );
      return;
    }
    if (resetProjects.has(captureProject.projectKey)) {
      ctx.ui.notify(
        "[pi-dual-mem] Dream is being reset in this session; try again after the reset finishes.",
        "info",
      );
      return;
    }
    const model = active.dream?.model ?? null;
    if (model === null) {
      ctx.ui.notify(
        `[pi-dual-mem] Dream is disabled. Set "dream.model": {"provider":"...","id":"..."} in ${userConfigPath(deps.agentDir)} to enable it.`,
        "info",
      );
      return;
    }
    const activeCoordinator = await ensureCoordinator(ctx, captureProject.projectKey);
    if (!activeCoordinator.isLeader()) await activeCoordinator.start();
    const domainSnapshot = resolveActiveDomains(active, deps.sessionDomains());
    const sessionId = ctx.sessionManager.getSessionId();
    const previousError = runOptions.previousError;
    const request = runOptions.request;
    const requestedMode = runOptions.mode;
    if (!activeCoordinator.isLeader()) {
      const queued = await deps.manualRequestStore
        .enqueue({
          projectKey: captureProject.projectKey,
          sessionId,
          domains: domainSnapshot,
          ...(previousError === undefined ? {} : { previousError }),
          ...(request === undefined ? {} : { request }),
          ...(requestedMode === undefined ? {} : { mode: requestedMode }),
        })
        .catch(() => false);
      const state = await deps.projectStateStore
        .load(captureProject.projectKey)
        .catch(() => undefined);
      const activeState = state?.active;
      const ttl = deps.coordinatorTtlMs ?? DREAM_COORDINATOR_TTL_MS;
      const fresh =
        activeState !== undefined &&
        Date.parse(activeState.heartbeatAt) + ttl >= currentDate().getTime();
      const running =
        fresh && activeState !== undefined
          ? ` Dream is running in session ${activeState.sessionId}${
              activeState.stage === undefined ? "" : ` (${activeState.stage})`
            }.`
          : "";
      ctx.ui.notify(
        `[pi-dual-mem] Dream is coordinated by another session.${running}${
          queued ? " Manual request queued." : " Manual request already queued."
        }`,
        "info",
      );
      return;
    }
    if (deps.runtime.isRunning()) {
      const queued = await deps.manualRequestStore
        .enqueue({
          projectKey: captureProject.projectKey,
          sessionId,
          domains: domainSnapshot,
          ...(previousError === undefined ? {} : { previousError }),
          ...(request === undefined ? {} : { request }),
          ...(requestedMode === undefined ? {} : { mode: requestedMode }),
        })
        .catch(() => false);
      ctx.ui.notify(
        `[pi-dual-mem] Dream is already running.${
          queued ? " Manual rerun request queued." : " Manual rerun request already queued."
        }`,
        "info",
      );
      return;
    }
    const queuedManual = await deps.manualRequestStore
      .load(captureProject.projectKey)
      .catch(() => undefined);
    const mergedDomains = [...new Set([...(queuedManual?.domains ?? []), ...domainSnapshot])];
    const effectivePreviousError = previousError ?? queuedManual?.previousError;
    const effectiveRequest = request ?? queuedManual?.request;
    const effectiveMode = requestedMode ?? queuedManual?.mode ?? "full";
    const started = deps.runtime.startLocked(ctx, {
      projectKey: captureProject.projectKey,
      projectRoot: captureProject.root,
      config: active,
      sessionDomains: mergedDomains,
      ...(effectivePreviousError === undefined ? {} : { previousError: effectivePreviousError }),
      ...(effectiveRequest === undefined ? {} : { request: effectiveRequest }),
      mode: effectiveMode,
    });
    let claimedManual: DreamManualRequest | undefined;
    if (started.started) {
      claimedManual = await deps.manualRequestStore
        .take(captureProject.projectKey)
        .catch(() => undefined);
    }
    if (!started.started) {
      await deps.manualRequestStore
        .merge({
          projectKey: captureProject.projectKey,
          sessionId,
          domains: mergedDomains,
          ...(effectivePreviousError === undefined
            ? {}
            : { previousError: effectivePreviousError }),
          ...(effectiveRequest === undefined ? {} : { request: effectiveRequest }),
          mode: effectiveMode,
        })
        .catch(() => undefined);
      ctx.ui.notify(
        `[pi-dual-mem] ${started.result.error ?? "Dream could not start."} Manual request queued.`,
        "info",
      );
      return;
    }
    ctx.ui.notify(`[pi-dual-mem] Dream started using ${model.provider}/${model.id}.`, "info");
    let overlapped = false;
    deps.trackBackground(
      started.promise
        .then(async (result) => {
          if (result.overlap === true) {
            overlapped = true;
            await restoreTriggerClaims(claimedManual, undefined);
            if (result.overlapReason === "lock") {
              scheduleOverlapRetry(ctx, captureProject.projectKey);
            }
            return;
          }
          if (!result.ok && result.cancelled !== true) {
            ctx.ui.notify(
              `[pi-dual-mem] Dream failed: ${result.error ?? "unknown error"}`,
              "warning",
            );
          }
        })
        .finally(() => {
          if (!overlapped && !isShuttingDown() && gate.holdsLease(captureProject.projectKey)) {
            void processPendingTriggers(ctx);
          }
        }),
    );
  };

  return {
    gate,
    coordinator: () => coordinator,
    coordinatorProjectKey: () => coordinatorProjectKey,
    ensureCoordinator,
    beginReset: (projectKey) => {
      resetProjects.add(projectKey);
    },
    endReset: (projectKey) => {
      resetProjects.delete(projectKey);
    },
    hasPendingTrigger: async (projectKey) => {
      const [manual, rerun] = await Promise.all([
        deps.manualRequestStore.load(projectKey).catch(() => undefined),
        deps.rerunStore.load(projectKey).catch(() => undefined),
      ]);
      return manual !== undefined || rerun !== undefined;
    },
    stopCoordinator: async () => {
      clearOverlapRetry();
      const current = coordinator;
      coordinator = undefined;
      coordinatorProjectKey = undefined;
      coordinatorDataDir = undefined;
      if (current !== undefined) await current.stop();
    },
    beforeAgentStart: async (ctx) => {
      if (isShuttingDown()) return;
      const key = coordinatorProjectKey;
      if (key === undefined || !gate.holdsLease(key)) return;
      sessionEndScheduler.cancel();
      await sessionEndScheduler.prepare(ctx).catch(() => undefined);
    },
    cancelSessionEnd: () => {
      const key = coordinatorProjectKey;
      if (key !== undefined && gate.holdsLease(key)) sessionEndScheduler.cancel();
    },
    noteAgentSettled: (ctx) => {
      const key = coordinatorProjectKey;
      if (key !== undefined && gate.holdsLease(key)) sessionEndScheduler.noteSettled(ctx);
    },
    startManualDream,
    stopSchedulersAndDrain: async () => {
      dispatchState = "shutting-down";
      clearOverlapRetry();
      sessionEndScheduler.stop();
      nightlyScheduler.stop();
      nightlyContext = undefined;
      await sessionEndScheduler.drain();
      await nightlyScheduler.drain();
    },
    onConfigChanged,
  };
}
