/**
 * Shared dream state for one project: the in-memory cache of the active/last
 * dream record, the stale-record settlement, the serialized state write queue
 * and the poll that refreshes the cache from another session's writes.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { hostname as osHostname } from "node:os";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DreamProgress } from "./dream.js";
import type { DreamCoordinator } from "./dream-coordinator.js";
import {
  DREAM_PROJECT_STATE_TTL_MS,
  DREAM_PROJECT_STATE_VERSION,
  type DreamProjectActiveState,
  type DreamProjectCounts,
  type DreamProjectLastState,
  type DreamProjectOutcome,
  type DreamProjectState,
  type DreamProjectStateStore,
  projectStateProgress,
} from "./dream-state.js";

export interface ActiveDreamRun {
  readonly runId: string;
  readonly projectKey: string;
  readonly sessionId: string;
  readonly startedAt: string;
  readonly modelLabel?: string;
  readonly domains: readonly string[];
  readonly controller: AbortController;
  ownsLock: boolean;
  interrupted: boolean;
  finished: boolean;
  latestProgress?: DreamProgress;
  promise?: Promise<unknown>;
}

export interface SharedDreamStateDeps {
  readonly projectStateStore: DreamProjectStateStore;
  readonly getCoordinator: () => DreamCoordinator | undefined;
  readonly getCoordinatorProjectKey: () => string | undefined;
  readonly now: () => Date;
  readonly ttlMs?: number;
  readonly pollMs: number;
  readonly onPanelChange: (ctx: ExtensionContext) => void;
}

export interface SharedDreamState {
  projectKey(): string | undefined;
  selectProject(projectKey: string): void;
  reset(): void;
  cached(projectKey: string): DreamProjectState | undefined;
  progress(): DreamProgress | undefined;
  load(projectKey?: string): Promise<void>;
  poll(ctx: ExtensionContext): Promise<void>;
  startPoll(ctx: ExtensionContext): void;
  stopPoll(): void;
  settleLoaded(
    projectKey: string,
    loaded: DreamProjectState | undefined,
  ): Promise<DreamProjectState | undefined>;
  enqueueActive(run: ActiveDreamRun, progress: DreamProgress): void;
  finishRun(
    run: ActiveDreamRun,
    outcome: DreamProjectOutcome,
    reportPath: string | undefined,
    error: string | undefined,
  ): Promise<void>;
  drain(): Promise<void>;
}

export function createSharedDreamState(deps: SharedDreamStateDeps): SharedDreamState {
  const ttlMs = deps.ttlMs ?? DREAM_PROJECT_STATE_TTL_MS;
  let projectKey: string | undefined;
  let cacheKey: string | undefined;
  let cache: DreamProjectState | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let writeQueue: Promise<void> = Promise.resolve();

  const progressForPanel = (): DreamProgress | undefined => {
    const activeProjectKey = deps.getCoordinatorProjectKey() ?? projectKey;
    if (activeProjectKey === undefined || cacheKey !== activeProjectKey) return undefined;
    return projectStateProgress(cache, { now: deps.now(), ttlMs });
  };

  const selectProject = (next: string): void => {
    if (projectKey !== next) {
      cacheKey = undefined;
      cache = undefined;
    }
    projectKey = next;
  };

  const enqueueWrite = (task: () => Promise<void>): Promise<void> => {
    const next = writeQueue.then(task, task).catch(() => undefined);
    writeQueue = next;
    return next;
  };

  const settleLoaded = async (
    targetKey: string,
    loaded: DreamProjectState | undefined,
  ): Promise<DreamProjectState | undefined> => {
    if (loaded?.active === undefined) return loaded;
    const coordinator = deps.getCoordinator();
    if (coordinator === undefined || !coordinator.isLeader()) return loaded;
    const now = deps.now();
    if (projectStateProgress(loaded, { now, ttlMs })?.outcome !== "interrupted") return loaded;
    let settled: DreamProjectState | undefined;
    await enqueueWrite(async () => {
      const current = deps.getCoordinator();
      if (current === undefined || !current.isLeader()) return;
      settled = await deps.projectStateStore.settleStale(targetKey, { now, ttlMs });
    });
    return settled ?? loaded;
  };

  const load = async (targetKey = projectKey): Promise<void> => {
    if (targetKey === undefined) return;
    if (projectKey !== targetKey) selectProject(targetKey);
    const loaded = await deps.projectStateStore.load(targetKey).catch(() => undefined);
    const settled = await settleLoaded(targetKey, loaded);
    if (projectKey !== targetKey) return;
    cacheKey = targetKey;
    cache = settled;
  };

  const poll = async (ctx: ExtensionContext): Promise<void> => {
    const targetKey = deps.getCoordinatorProjectKey() ?? projectKey;
    if (targetKey === undefined) return;
    const before = JSON.stringify(progressForPanel());
    const loaded = await deps.projectStateStore.load(targetKey).catch(() => undefined);
    if ((deps.getCoordinatorProjectKey() ?? projectKey) !== targetKey) return;
    const settled = await settleLoaded(targetKey, loaded);
    if ((deps.getCoordinatorProjectKey() ?? projectKey) !== targetKey) return;
    projectKey = targetKey;
    cacheKey = targetKey;
    cache = settled;
    if (JSON.stringify(progressForPanel()) !== before) deps.onPanelChange(ctx);
  };

  const stopPoll = (): void => {
    if (pollTimer === undefined) return;
    clearInterval(pollTimer);
    pollTimer = undefined;
  };

  const startPoll = (ctx: ExtensionContext): void => {
    stopPoll();
    if (deps.pollMs <= 0) return;
    pollTimer = setInterval(() => {
      void poll(ctx).catch(() => undefined);
    }, deps.pollMs);
    pollTimer.unref?.();
  };

  const projectCountsFromProgress = (progress: DreamProgress | undefined): DreamProjectCounts => ({
    ...(progress?.total === undefined ? {} : { total: progress.total }),
    ...(progress?.scanned === undefined ? {} : { scanned: progress.scanned }),
    ...(progress?.outsideWindow === undefined ? {} : { outsideWindow: progress.outsideWindow }),
    ...(progress?.unreadable === undefined ? {} : { unreadable: progress.unreadable }),
    ...(progress?.consumed === undefined ? {} : { consumed: progress.consumed }),
    ...(progress?.remaining === undefined ? {} : { remaining: progress.remaining }),
    ...(progress?.queued === undefined ? {} : { queued: progress.queued }),
    ...(progress?.duplicates === undefined ? {} : { duplicates: progress.duplicates }),
    ...(progress?.quarantined === undefined ? {} : { quarantined: progress.quarantined }),
    ...(progress?.skipped === undefined ? {} : { skipped: progress.skipped }),
    ...(progress?.refusedCollision === undefined
      ? {}
      : { refusedCollision: progress.refusedCollision }),
  });

  const enqueueActive = (run: ActiveDreamRun, progress: DreamProgress): void => {
    const coordinator = deps.getCoordinator();
    if (
      !run.ownsLock ||
      progress.outcome !== "running" ||
      run.interrupted ||
      run.finished ||
      coordinator === undefined ||
      !coordinator.isLeader()
    ) {
      return;
    }
    const active: DreamProjectActiveState = {
      runId: run.runId,
      sessionId: run.sessionId,
      pid: process.pid,
      hostname: osHostname(),
      startedAt: run.startedAt,
      heartbeatAt: deps.now().toISOString(),
      ...(progress.stage === undefined ? {} : { stage: progress.stage }),
      ...(run.modelLabel === undefined ? {} : { model: run.modelLabel }),
      project: run.projectKey,
      ...(run.domains.length === 0 ? {} : { domains: [...run.domains] }),
      ...projectCountsFromProgress(progress),
      ...(progress.error === undefined ? {} : { error: progress.error }),
      ...(progress.reportPath === undefined ? {} : { reportPath: progress.reportPath }),
    };
    const previousLast = cacheKey === run.projectKey ? cache?.last : undefined;
    projectKey = run.projectKey;
    cacheKey = run.projectKey;
    cache = {
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey: run.projectKey,
      active,
      ...(previousLast === undefined ? {} : { last: previousLast }),
    };
    void enqueueWrite(async () => {
      const current = deps.getCoordinator();
      if (current === undefined || !current.isLeader()) return;
      await deps.projectStateStore.updateActive(run.projectKey, active);
    });
  };

  const finishRun = async (
    run: ActiveDreamRun,
    outcome: DreamProjectOutcome,
    reportPath: string | undefined,
    error: string | undefined,
  ): Promise<void> => {
    run.finished = true;
    const progress = run.latestProgress;
    const last: DreamProjectLastState = {
      outcome,
      finishedAt: deps.now().toISOString(),
      ...(run.modelLabel === undefined ? {} : { model: run.modelLabel }),
      project: run.projectKey,
      ...(run.domains.length === 0 ? {} : { domains: [...run.domains] }),
      ...projectCountsFromProgress(progress),
      ...((reportPath ?? progress?.reportPath) === undefined
        ? {}
        : { reportPath: reportPath ?? progress?.reportPath }),
      ...((error ?? progress?.error) === undefined ? {} : { error: error ?? progress?.error }),
    };
    const owningCoordinator = deps.getCoordinator();
    if (owningCoordinator === undefined || !owningCoordinator.isLeader()) return;
    projectKey = run.projectKey;
    cacheKey = run.projectKey;
    cache = {
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey: run.projectKey,
      last,
    };
    await enqueueWrite(async () => {
      const current = deps.getCoordinator();
      if (current !== owningCoordinator || !owningCoordinator.isLeader()) return;
      await deps.projectStateStore.finish(run.projectKey, last);
    });
  };

  return {
    projectKey: () => projectKey,
    selectProject,
    reset: () => {
      projectKey = undefined;
      cacheKey = undefined;
      cache = undefined;
    },
    cached: (targetKey) => (cacheKey === targetKey ? cache : undefined),
    progress: progressForPanel,
    load,
    poll,
    startPoll,
    stopPoll,
    settleLoaded,
    enqueueActive,
    finishRun,
    drain: () => writeQueue.catch(() => undefined),
  };
}
