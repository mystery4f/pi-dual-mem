import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  CaptureObserver,
  type CaptureObserverContext,
  resolveCaptureProject,
} from "./capture-observation.js";
import { CaptureStore } from "./capture-store.js";
import { ChangeLog } from "./changes.js";
import { registerMemoryCommand } from "./commands/memory.js";
import {
  DEFAULT_CAPTURE_WINDOW,
  type DualMemConfig,
  legacySettingsWarning,
  loadConfig,
  userConfigPath,
} from "./config.js";
import { runHeuristicCuration } from "./curate.js";
import { type DebugModule, debugLogger } from "./debug.js";
import { DomainLayout } from "./domain-store.js";
import { DomainStores } from "./domain-stores.js";
import { DreamProjectActivityStore, DreamRerunRequestStore } from "./dream-activity.js";
import { createDreamControl } from "./dream-control.js";
import { DREAM_COORDINATOR_TTL_MS, DreamCoordinatorStore } from "./dream-coordinator.js";
import { type openDurableDreamRuntime, readDurableDreamCheckpoint } from "./dream-durable.js";
import type { DreamJournalEntry } from "./dream-journal.js";
import { analyzeDreamInputs, NightlyScheduleStore } from "./dream-nightly.js";
import { type DreamProgress, executeProvisionalCandidate } from "./dream-run.js";
import { createDreamRuntime } from "./dream-runtime.js";
import {
  computeSessionEndActivityKey,
  readSessionEndSignal as readSessionEndSignalFromCaptures,
  SessionEndDreamStateStore,
} from "./dream-session-end.js";
import {
  DREAM_PROJECT_STATE_TTL_MS,
  DreamManualRequestStore,
  DreamProjectStateStore,
} from "./dream-state.js";
import { createDreamTriggers, createLeaderGate, type DreamTriggers } from "./dream-triggers.js";
import { loadDurableDreamJournal } from "./dream-view.js";
import { type EntryRecord, slugForName } from "./entry-file.js";
import { memorySections, renderSectionsForPrompt, sectionsMissingFrom } from "./injection.js";
import {
  applyInjectionBudgetWithKept,
  collectSections,
  profileDocumentRelativePath,
} from "./injection-budget.js";
import { findLegacyMemoryTools, legacyMemoryWarning } from "./legacy-memory.js";
import { PROFILE_DOCUMENT_NAME } from "./library-descriptions.js";
import { PendingWrites } from "./pending.js";
import { PendingReviewService } from "./pending-review.js";
import { encodeProjectKey } from "./project-key.js";
import { ProvenanceStore } from "./provenance.js";
import { QuarantineStore } from "./quarantine.js";
import {
  buildRecall,
  RECALL_CUSTOM_TYPE,
  RECALL_QUERY_MAX_CHARS,
  type RecallBuildResult,
} from "./recall.js";
import { ReviewStore } from "./review-store.js";
import { readSessionDomains, resolveActiveDomains } from "./session-domains.js";
import { createSharedDreamState } from "./shared-dream-state.js";
import { SnapshotService } from "./snapshot.js";
import { buildStatus, configSnapshot, type StatusLines } from "./status.js";
import { createCreateDomainTool } from "./tools/create-domain.js";
import { createDeleteTool } from "./tools/delete.js";
import { createListDomainsTool } from "./tools/list-domains.js";
import { createListMemoriesTool } from "./tools/list-memories.js";
import { createListPendingTool } from "./tools/list-pending.js";
import { createMoveTool } from "./tools/move.js";
import { createReadTool } from "./tools/read.js";
import { createUpdateDomainTool } from "./tools/update-domain.js";
import { createUpsertTool } from "./tools/upsert.js";
import { PanelWidget } from "./ui/panel-widget.js";
import {
  normalizeRecallCardData,
  RECALL_ENTRY_TYPE,
  type RecallCardData,
  renderRecallCard,
} from "./ui/recall-card.js";
import { type UsageEntryTarget, UsageStore } from "./usage.js";
import { WorkModeFeedbackStore } from "./work-mode-feedback.js";

const STATUS_WIDGET_KEY = "pi-dual-mem-status";

export interface ExtensionOptions {
  /** pi agent directory holding `pi-dual-mem.json`; defaults to pi's own agent dir. */
  readonly agentDir?: string;
  /** Project root read for `.pi/pi-dual-mem.json`; defaults to the process cwd. */
  readonly cwd?: string;
  /** Override the durable dream runtime opener for tests. */
  readonly openDreamRuntime?: typeof openDurableDreamRuntime;
  /** Override the read-only dream journal lookup for tests. */
  readonly loadDreamJournal?: (
    dataDir: string,
    projectKey: string,
    mode?: import("./dream-mode.js").DreamRunMode,
  ) => Promise<DreamJournalEntry | undefined>;
  /** Override the wall clock for nightly scheduler tests. */
  readonly now?: () => Date;
  /** Override the nightly scheduler poll interval for tests. */
  readonly nightlyPollMs?: number;
  /** Override the session-end dream debounce for tests. */
  readonly sessionEndDebounceMs?: number;
  /** Override the session-end dream minimum interval for tests. */
  readonly sessionEndMinIntervalMs?: number;
  /** Override the session-end shared activity poll interval for tests. */
  readonly sessionEndPollMs?: number;
  /** Override the coordinator lease heartbeat interval for tests. */
  readonly coordinatorHeartbeatMs?: number;
  /** Override the coordinator lease TTL for tests. */
  readonly coordinatorTtlMs?: number;
  /** Override the coordinator retry interval for tests. */
  readonly coordinatorRetryMs?: number;
  /** Override the shared dream-state poll interval for tests. */
  readonly dreamStatePollMs?: number;
  /** Override the recall build timeout for tests. */
  readonly recallTimeoutMs?: number;
}

export default function piDualMemExtension(pi: ExtensionAPI, options: ExtensionOptions = {}): void {
  // Loading runs with throwing action stubs: settings may only be read from a
  // real runtime (session_start or a later action), never in this factory.
  let config: DualMemConfig = loadConfig();
  let configLoaded = false;
  const agentDir = options.agentDir ?? getAgentDir();
  let configCwd = options.cwd ?? process.cwd();
  let sessionDomains: readonly string[] | undefined;
  const changeLog = new ChangeLog(config.dataDir);
  const usage = new UsageStore(config.dataDir);
  const provenance = new ProvenanceStore(config.dataDir);
  const quarantine = new QuarantineStore(config.dataDir);
  const captureStore = new CaptureStore(config.dataDir);
  const reviewStore = new ReviewStore(config.dataDir);
  const coordinatorStore = new DreamCoordinatorStore(config.dataDir);
  const projectStateStore = new DreamProjectStateStore(config.dataDir);
  const manualRequestStore = new DreamManualRequestStore(config.dataDir);
  const nightlyStore = new NightlyScheduleStore(config.dataDir);
  const sessionEndStore = new SessionEndDreamStateStore(config.dataDir);
  const activityStore = new DreamProjectActivityStore(config.dataDir);
  const rerunStore = new DreamRerunRequestStore(config.dataDir);
  const feedbackStore = new WorkModeFeedbackStore(config.dataDir);
  const pendingWrites = new PendingWrites();
  const backgroundTasks = new Set<Promise<unknown>>();
  const trackBackground = (promise: Promise<unknown>): void => {
    const tracked = promise.catch(() => undefined);
    backgroundTasks.add(tracked);
    void tracked.then(() => {
      backgroundTasks.delete(tracked);
    });
  };
  const captureObserver = new CaptureObserver({
    sink: captureStore,
    log: (module, event, data) => debugLogger.log(module, event, data),
  });
  const captureContext = (ctx: ExtensionContext): CaptureObserverContext => ({
    cwd: ctx.cwd,
    sessionId: ctx.sessionManager.getSessionId(),
    notify: (message, type) => ctx.ui.notify(message, type),
  });
  const domainLayout = new DomainLayout({
    dataDir: config.dataDir,
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
    keyOptions: { projectKey: config.projectKey, aliases: config.projectAliases },
    activeDomains: config.activeDomains,
    definedDomains: config.domainDefinitions,
  });
  const domainStores = new DomainStores({
    layout: domainLayout,
    globalEntriesDir: join(config.dataDir, "global", "entries"),
    profileEntriesDir: join(config.dataDir, "profile", "entries"),
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
  });

  let configSignature = "";
  let recallQuery: string | undefined;
  let recallInputGeneration = 0;
  let recallCardKey: string | undefined;
  let recallCache:
    | {
        readonly key: string;
        readonly promise: Promise<RecallBuildResult | undefined>;
      }
    | undefined;
  const clearRecallQuery = (): void => {
    recallQuery = undefined;
    recallCache = undefined;
    recallCardKey = undefined;
  };
  const configureStores = (next: DualMemConfig): void => {
    changeLog.configure(next.dataDir);
    usage.configure(next.dataDir);
    provenance.configure(next.dataDir);
    quarantine.configure(next.dataDir);
    captureStore.configure(next.dataDir);
    reviewStore.configure(next.dataDir, { expireDays: next.pending?.expireDays });
    nightlyStore.configure(next.dataDir);
    coordinatorStore.configure(next.dataDir);
    projectStateStore.configure(next.dataDir);
    sharedState.reset();
    manualRequestStore.configure(next.dataDir);
    sessionEndStore.configure(next.dataDir);
    activityStore.configure(next.dataDir);
    rerunStore.configure(next.dataDir);
    feedbackStore.configure(next.dataDir);
    domainLayout.configure({
      dataDir: next.dataDir,
      bodyLimit: next.entryBodyCharLimit,
      descriptionLimit: next.descriptionCharLimit,
      indexLimit: next.indexCharLimit,
      keyOptions: { projectKey: next.projectKey, aliases: next.projectAliases },
      activeDomains: resolveActiveDomains(next, sessionDomains),
      definedDomains: next.domainDefinitions,
    });
    domainStores.configure({
      layout: domainLayout,
      globalEntriesDir: join(next.dataDir, "global", "entries"),
      profileEntriesDir: join(next.dataDir, "profile", "entries"),
      bodyLimit: next.entryBodyCharLimit,
      descriptionLimit: next.descriptionCharLimit,
      indexLimit: next.indexCharLimit,
    });
  };
  const applyConfig = (next: DualMemConfig): void => {
    const previous = configLoaded ? config : undefined;
    config = next;
    configLoaded = true;
    configSignature = JSON.stringify(next);
    recallCache = undefined;
    configureStores(next);
    debugLogger.configure({ enabled: next.debug.enabled, path: next.debug.path });
    debugLogger.log("config", "resolved", configSnapshot(next));
    if (previous !== undefined) {
      void triggers.onConfigChanged().catch(() => undefined);
    }
  };
  const ensureConfig = (): DualMemConfig => {
    const next = loadConfig({ agentDir, cwd: configCwd });
    if (!configLoaded || JSON.stringify(next) !== configSignature) applyConfig(next);
    return config;
  };
  const refreshConfig = (cwd: string): DualMemConfig => {
    configCwd = cwd;
    applyConfig(loadConfig({ agentDir, cwd }));
    return config;
  };
  const debugLibraries = async (ctx: ExtensionContext) => {
    const libraries = await domainStores.resolveAll(ctx);
    const states = await Promise.all(libraries.map((library) => library.store.read()));
    return libraries.map((library, index) => ({
      location: library.location,
      entries: states[index]?.entries.length ?? 0,
      invalid: states[index]?.invalid.length ?? 0,
      indexUsage: states[index]?.indexUsage ?? 0,
    }));
  };
  const debugLog = async (
    module: DebugModule,
    event: string,
    ctx: ExtensionContext,
    extra: Record<string, unknown> = {},
  ): Promise<void> => {
    if (!debugLogger.isEnabled()) return;
    let libraries: unknown;
    try {
      libraries = await debugLibraries(ctx);
    } catch {
      libraries = undefined;
    }
    debugLogger.log(module, event, { config: configSnapshot(ensureConfig()), libraries, ...extra });
  };

  const LIGHT_CHECKPOINT_CACHE_TTL_MS = 15_000;
  const lightCheckpointCache = new Map<
    string,
    { readonly expiresAt: number; readonly attemptedIds: ReadonlySet<string> | undefined }
  >();
  // Status refreshes are frequent; re-reading the durable JSONL each time is too
  // heavy, so cache the light checkpoint's attempted ids briefly.
  const readLightAttemptedCaptureIds = async (
    directory: string,
    projectKey: string,
  ): Promise<ReadonlySet<string> | undefined> => {
    const key = `${directory}\n${projectKey}`;
    const cached = lightCheckpointCache.get(key);
    const now = Date.now();
    if (cached !== undefined && cached.expiresAt > now) return cached.attemptedIds;
    try {
      const checkpoint = await readDurableDreamCheckpoint(directory, projectKey, "light");
      const attemptedIds =
        checkpoint?.lastAttemptCaptureIds === undefined
          ? undefined
          : new Set(checkpoint.lastAttemptCaptureIds);
      lightCheckpointCache.set(key, {
        expiresAt: now + LIGHT_CHECKPOINT_CACHE_TTL_MS,
        attemptedIds,
      });
      return attemptedIds;
    } catch {
      lightCheckpointCache.delete(key);
      return undefined;
    }
  };
  const readCaptureStatus = async (ctx: ExtensionContext) => {
    const activeConfig = ensureConfig();
    const project = await resolveCaptureProject(ctx.cwd, {
      projectKey: activeConfig.projectKey,
      aliases: activeConfig.projectAliases,
    }).catch(() => undefined);
    if (project === undefined) return undefined;
    const attemptedIds = await readLightAttemptedCaptureIds(
      join(activeConfig.dataDir, "dream-durable", encodeProjectKey(project.projectKey)),
      project.projectKey,
    );
    const [captures, provisional] = await Promise.all([
      captureStore
        .counts(
          project.projectKey,
          activeConfig.capture?.window ?? DEFAULT_CAPTURE_WINDOW,
          attemptedIds,
        )
        .catch(() => undefined),
      reviewStore.candidateCounts(project.projectKey).catch(() => undefined),
    ]);
    if (captures === undefined || provisional === undefined) return undefined;
    return {
      active: captures.active,
      unread: captures.unread,
      outsideWindow: captures.outsideWindow,
      refused: provisional.refused,
    };
  };
  let profileDocumentStamp: string | undefined;
  const snapshots = new SnapshotService(
    pi,
    async (ctx: ExtensionContext) => {
      const activeConfig = ensureConfig();
      const collected = await collectSections(domainLayout, domainStores, ctx, provenance);
      const profileDocumentPath = profileDocumentRelativePath(
        collected.profilePath,
        activeConfig.dataDir,
      );
      const sections =
        profileDocumentPath === undefined ? collected : { ...collected, profileDocumentPath };
      const budgeted = applyInjectionBudgetWithKept(
        sections,
        activeConfig.injectionCharLimit,
        activeConfig.descriptionCharLimit,
      );
      const injected: UsageEntryTarget[] = [];
      const add = (entries: readonly EntryRecord[] | undefined, dir: string | undefined): void => {
        if (dir === undefined || entries === undefined) return;
        for (const entry of entries) injected.push({ dir, name: entry.name });
      };
      add(budgeted.kept[0], sections.profilePath);
      add(budgeted.kept[1], sections.globalPath);
      add(budgeted.kept[2], sections.selfPath);
      for (const [offset, domain] of sections.shared.entries())
        add(budgeted.kept[offset + 3], domain.path);
      return { content: budgeted.content, injected };
    },
    async (injected) => {
      await usage.recordInjections(injected);
    },
  );

  const statusExpanded = new Map<string, boolean>();
  let currentStatus: StatusLines | undefined;
  let currentProgress: DreamProgress | undefined;
  let progressExpanded = false;
  const fallbackStatus: StatusLines = {
    folded: { usage: "memory unavailable" },
    expanded: {
      usage: "memory unavailable",
      domainsLabel: "",
      domains: [],
      domainsCompact: "",
    },
  };
  const currentDate = (): Date => options.now?.() ?? new Date();
  let triggers: DreamTriggers;
  const gate = createLeaderGate(() => triggers.coordinator());
  const sharedState = createSharedDreamState({
    projectStateStore,
    getCoordinator: () => triggers.coordinator(),
    isLeader: (projectKey) => gate.holdsLease(projectKey),
    getCoordinatorProjectKey: () => triggers.coordinatorProjectKey(),
    now: currentDate,
    ...(options.coordinatorTtlMs === undefined ? {} : { ttlMs: options.coordinatorTtlMs }),
    pollMs: options.dreamStatePollMs ?? 1_000,
    onPanelChange: (ctx) => renderPanel(ctx),
  });
  const panelProgress = (): DreamProgress | undefined => currentProgress ?? sharedState.progress();
  const renderPanel = (ctx: ExtensionContext): void => {
    const status = currentStatus ?? fallbackStatus;
    const progress = panelProgress();
    ctx.ui.setWidget(
      STATUS_WIDGET_KEY,
      (tui) =>
        new PanelWidget({
          status,
          ...(progress === undefined ? {} : { progress }),
          isStatusExpanded: () => statusExpanded.get(STATUS_WIDGET_KEY) === true,
          onToggleStatus: () => {
            statusExpanded.set(STATUS_WIDGET_KEY, statusExpanded.get(STATUS_WIDGET_KEY) !== true);
            tui.requestRender();
          },
          isProgressExpanded: () => progressExpanded,
          onToggleProgress: () => {
            progressExpanded = !progressExpanded;
            tui.requestRender();
          },
        }),
      {
        placement: "aboveEditor",
      },
    );
  };
  const showDreamProgress = (ctx: ExtensionContext, progress: DreamProgress): void => {
    if (currentProgress === undefined) progressExpanded = false;
    currentProgress = progress;
    debugLogger.log("dream", "progress", {
      outcome: progress.outcome,
      stage: progress.stage,
      model: progress.model,
      project: progress.project,
      total: progress.total,
      scanned: progress.scanned,
      outsideWindow: progress.outsideWindow,
      unreadable: progress.unreadable,
      consumed: progress.consumed,
      remaining: progress.remaining,
      queued: progress.queued,
      errorChars: progress.error === undefined ? undefined : progress.error.length,
      reportPath: progress.reportPath,
    });
    renderPanel(ctx);
  };
  const clearDreamProgress = (ctx: ExtensionContext): void => {
    // A finished dream run may have advanced the light checkpoint; drop the
    // cached attempted ids before the status refresh that follows.
    lightCheckpointCache.clear();
    currentProgress = undefined;
    progressExpanded = false;
    renderPanel(ctx);
  };
  const pendingReview = new PendingReviewService({
    pendingWrites,
    reviewStore,
    quarantine,
    domainStores,
    changeLog,
    provenance,
    usage,
    snapshots,
    getConfig: () => ensureConfig(),
    userConfigPath: userConfigPath(agentDir),
    executeProvisionalCandidate,
    onChanged: (ctx) => refreshStatus(ctx),
    onProjectSelected: (projectKey) => sharedState.selectProject(projectKey),
    onReconciled: async (ctx, outcome) => {
      await debugLog("session", "pending_reconcile", ctx, {
        ok: outcome.ok,
        shared: outcome.shared,
        local: outcome.local,
      });
    },
  });
  const refreshStatus = async (ctx: ExtensionContext): Promise<void> => {
    const activeConfig = ensureConfig();
    await pendingReview.reconcile(ctx).catch(() => undefined);
    await sharedState.load();
    const capture = await readCaptureStatus(ctx).catch(() => undefined);
    const summary = pendingReview.summary();
    const status = await buildStatus(
      domainStores,
      ctx,
      activeConfig.indexCharLimit,
      summary,
      capture,
      snapshots.getCurrent()?.budget?.report,
    );
    currentStatus = status;
    renderPanel(ctx);
    await debugLog("session", "status", ctx, {
      pending: summary.total,
      shared: summary.shared,
      local: summary.local,
      capture,
    });
  };
  const readDreamFingerprintLibraries = async (ctx: ExtensionContext) => {
    const libraries = await domainStores.resolveAll(ctx);
    const states = await Promise.all(libraries.map((library) => library.store.read()));
    return libraries.map((library, index) => ({
      location: library.location,
      entries: (states[index]?.entries ?? []).map((entry) => ({
        name: entry.name,
        description: entry.description ?? "",
        type: entry.type,
        body: entry.body,
      })),
    }));
  };
  const readNightlyStats = async (ctx: ExtensionContext, projectKey: string) => {
    const activeConfig = ensureConfig();
    const snapshot = await captureStore.scanSnapshot(
      projectKey,
      undefined,
      activeConfig.capture?.window ?? DEFAULT_CAPTURE_WINDOW,
    );
    const libraries = await readDreamFingerprintLibraries(ctx);
    return analyzeDreamInputs(
      libraries,
      snapshot.records.map((record) => ({
        id: record.id,
        ...(record.text === undefined ? {} : { text: record.text }),
        ...(record.thinking === undefined ? {} : { thinking: record.thinking }),
        ...(record.tool === undefined
          ? {}
          : {
              tool: {
                name: record.tool.name,
                outcome: record.tool.outcome,
                ...(record.tool.path === undefined ? {} : { path: record.tool.path }),
                ...(record.tool.error === undefined ? {} : { error: record.tool.error }),
                ...(record.tool.target === undefined ? {} : { target: record.tool.target }),
              },
            }),
      })),
    );
  };
  const readSessionEndActivity = async (_ctx: ExtensionContext, projectKey: string) => {
    const history = await captureStore.readHistory(projectKey);
    const captureIds = history.records
      .filter((record) => record.kind !== "tool")
      .map((record) => record.id);
    return {
      activityKey: computeSessionEndActivityKey({ captureIds }),
      captureCount: captureIds.length,
    };
  };
  const readSessionEndSignal = async (_ctx: ExtensionContext, projectKey: string) => {
    const active = ensureConfig();
    const directory = join(active.dataDir, "dream-durable", encodeProjectKey(projectKey));
    const checkpoint = await readDurableDreamCheckpoint(directory, projectKey, "light").catch(
      () => undefined,
    );
    return readSessionEndSignalFromCaptures({
      captureStore,
      config: active,
      projectKey,
      ...(checkpoint?.captureCursor === undefined ? {} : { cursor: checkpoint.captureCursor }),
      ...(sessionDomains === undefined ? {} : { sessionDomains }),
    }).catch(() => undefined);
  };
  const resolveCurrentProject = async (ctx: ExtensionContext) => {
    const active = ensureConfig();
    const project = await resolveCaptureProject(ctx.cwd, {
      projectKey: active.projectKey,
      aliases: active.projectAliases,
    }).catch(() => undefined);
    return project === undefined
      ? undefined
      : { projectKey: project.projectKey, root: project.root };
  };
  const runtime = createDreamRuntime({
    agentDir,
    ...(options.openDreamRuntime === undefined
      ? {}
      : { openDreamRuntime: options.openDreamRuntime }),
    gate,
    sharedState,
    projectStateStore,
    captureStore,
    reviewStore,
    pendingWrites,
    changeLog,
    provenance,
    quarantine,
    usage,
    domainStores,
    refreshStatus,
    showProgress: showDreamProgress,
    clearProgress: clearDreamProgress,
    now: currentDate,
  });
  triggers = createDreamTriggers({
    gate,
    runtime,
    sharedState,
    coordinatorStore,
    projectStateStore,
    manualRequestStore,
    nightlyStore,
    sessionEndStore,
    activityStore,
    rerunStore,
    agentDir,
    ensureConfig,
    sessionDomains: () => sessionDomains,
    resolveCurrentProject,
    readNightlyStats,
    readSessionEndActivity,
    readSessionEndSignal,
    trackBackground,
    onSchedulerError: (error) => {
      debugLogger.log("dream", "nightly_scheduler_error", {
        error: error instanceof Error ? error.message : String(error),
      });
    },
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.coordinatorTtlMs === undefined
      ? {}
      : { coordinatorTtlMs: options.coordinatorTtlMs }),
    ...(options.coordinatorHeartbeatMs === undefined
      ? {}
      : { coordinatorHeartbeatMs: options.coordinatorHeartbeatMs }),
    ...(options.coordinatorRetryMs === undefined
      ? {}
      : { coordinatorRetryMs: options.coordinatorRetryMs }),
    ...(options.sessionEndDebounceMs === undefined
      ? {}
      : { sessionEndDebounceMs: options.sessionEndDebounceMs }),
    ...(options.sessionEndMinIntervalMs === undefined
      ? {}
      : { sessionEndMinIntervalMs: options.sessionEndMinIntervalMs }),
    ...(options.sessionEndPollMs === undefined
      ? {}
      : { sessionEndPollMs: options.sessionEndPollMs }),
    ...(options.nightlyPollMs === undefined ? {} : { nightlyPollMs: options.nightlyPollMs }),
  });
  pi.on("session_start", async (_event, ctx) => {
    sessionDomains = readSessionDomains(
      ctx.sessionManager.getBranch(),
      ctx.sessionManager.getSessionId(),
    );
    const activeConfig = refreshConfig(ctx.cwd);
    for (const warning of activeConfig.warnings) {
      ctx.ui.notify(`[pi-dual-mem] ${warning}`, "warning");
    }
    const legacySettings = legacySettingsWarning(pi.getSettings());
    if (legacySettings !== undefined) {
      ctx.ui.notify(`[pi-dual-mem] ${legacySettings}`, "warning");
    }
    const legacyTools = findLegacyMemoryTools(pi.getActiveTools());
    if (legacyTools.length > 0) {
      ctx.ui.notify(`[pi-dual-mem] ${legacyMemoryWarning(legacyTools)}`, "warning");
    }
    snapshots.reset();
    clearRecallQuery();
    domainLayout.clear();
    domainStores.clear();
    captureObserver.resetSession();
    sharedState.reset();
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: activeConfig.projectKey,
      aliases: activeConfig.projectAliases,
    }).catch(() => undefined);
    await refreshStatus(ctx).catch(() => {});
    sharedState.startPoll(ctx);
    const projectKeyForCoordinator = captureProject?.projectKey;
    const activeCoordinator =
      projectKeyForCoordinator === undefined
        ? undefined
        : await triggers.ensureCoordinator(ctx, projectKeyForCoordinator);
    await activeCoordinator?.start();
    // Leadership is decided: one immediate poll, then the regular schedule.
    await sharedState.pollNow(ctx).catch(() => undefined);
    await debugLog("session", "session_start", ctx, {
      pending: pendingWrites.list().length,
      capture: await readCaptureStatus(ctx).catch(() => undefined),
    });
  });
  pi.on("session_shutdown", async () => {
    sharedState.stopPoll();
    runtime.interruptActive();
    await runtime.stop();
    await triggers.stopSchedulersAndDrain();
    await triggers.stopCoordinator();
    for (let round = 0; round < 10; round += 1) {
      const pending = new Set<Promise<unknown>>(backgroundTasks);
      if (pending.size === 0) break;
      await Promise.allSettled([...pending]);
    }
    await sharedState.drain();
  });
  pi.registerEntryRenderer<RecallCardData>(RECALL_ENTRY_TYPE, (entry, { expanded }, theme) => {
    const data = normalizeRecallCardData(entry.data);
    return data === undefined ? undefined : renderRecallCard(data, expanded, theme);
  });
  pi.on("input", async (event) => {
    recallInputGeneration += 1;
    recallCache = undefined;
    recallCardKey = undefined;
    const raw = event.text.trim().slice(0, RECALL_QUERY_MAX_CHARS);
    recallQuery = raw.length === 0 || raw.startsWith("/") ? undefined : raw;
  });
  pi.on("context", async (event, ctx) => {
    const active = ensureConfig();
    if (active.recall.auto.enabled !== true) return undefined;
    if (recallQuery === undefined) return undefined;
    const query = recallQuery;
    const activeDomains = resolveActiveDomains(active, sessionDomains);
    const key = [
      String(recallInputGeneration),
      query,
      configSignature,
      activeDomains.join(","),
      active.projectKey ?? "",
      configCwd,
    ].join("\u0000");
    if (recallCache === undefined || recallCache.key !== key) {
      const promise = buildRecall({
        config: active,
        projectKey: active.projectKey ?? "",
        activeDomains,
        query,
        timeoutMs: options.recallTimeoutMs,
      }).catch(() => undefined);
      recallCache = { key, promise };
    }
    const started = Date.now();
    const built = await recallCache.promise;
    if (built === undefined || built.text.length === 0) return undefined;
    if (recallCardKey !== key) {
      try {
        pi.appendEntry<RecallCardData>(RECALL_ENTRY_TYPE, {
          query,
          confirmed: built.confirmedItems,
          confirmedTotal: built.confirmedTotal,
          pending: built.pendingItems,
          pendingTotal: built.pendingTotal,
          truncated: built.truncated,
        });
        recallCardKey = key;
      } catch {
        // A display-entry failure must not break the model's recall block.
      }
    }
    const message = {
      role: "custom" as const,
      customType: RECALL_CUSTOM_TYPE,
      content: built.text,
      display: false,
      timestamp: Date.now(),
    };
    await debugLog("recall", "context", ctx, {
      durationMs: Date.now() - started,
      chars: built.text.length,
      confirmedCount: built.confirmedCount,
      pendingCount: built.pendingCount,
      confirmedTotal: built.confirmedTotal,
      pendingTotal: built.pendingTotal,
      truncated: built.truncated,
    }).catch(() => undefined);
    return { messages: [...event.messages, message] };
  });
  pi.on("agent_end", async () => {
    clearRecallQuery();
  });
  pi.on("before_agent_start", async (event, ctx) => {
    ensureConfig();
    if (event.messageType === "user") {
      const expanded = event.prompt.trim().slice(0, RECALL_QUERY_MAX_CHARS);
      recallQuery = expanded.length === 0 || expanded.startsWith("/") ? undefined : expanded;
    } else {
      recallQuery = undefined;
    }
    recallCache = undefined;
    recallCardKey = undefined;
    await triggers.beforeAgentStart(ctx);
    const currentSessionId = ctx.sessionManager.getSessionId();
    const hadCurrentSnapshot = snapshots.getCurrent()?.sessionId === currentSessionId;
    let snapshot = await snapshots.ensure(ctx);
    const profileResolved = await domainStores.resolve(ctx, "profile").catch(() => undefined);
    let profileStamp: string | undefined;
    if (profileResolved?.ok === true) {
      const profileFile = join(
        resolve(profileResolved.value.store.dir),
        `${slugForName(PROFILE_DOCUMENT_NAME)}.md`,
      );
      const info = await stat(profileFile).catch(() => undefined);
      profileStamp = `${profileFile}|${info?.mtimeMs ?? 0}|${info?.size ?? -1}`;
    }
    if (
      hadCurrentSnapshot &&
      profileDocumentStamp !== undefined &&
      profileStamp !== undefined &&
      profileStamp !== profileDocumentStamp
    ) {
      snapshot = await snapshots.refresh(ctx, { recordUsage: false });
    }
    profileDocumentStamp = profileStamp;
    const sections = memorySections(snapshot);
    if (debugLogger.isEnabled()) {
      debugLogger.log("inject", "before_agent_start", {
        budget: snapshot.budget,
        snapshot: {
          profileChars: snapshot.profile?.length ?? 0,
          globalChars: snapshot.global.length,
          domainsChars: snapshot.domains.length,
        },
        sections: Object.keys(sections),
        pending: pendingWrites.list().length,
      });
    }
    event.systemPromptOptions.sections = {
      ...event.systemPromptOptions.sections,
      ...sections,
    };
    await refreshStatus(ctx).catch(() => {});
    if (event.messageType === "user") {
      await captureObserver.observeUserPrompt(captureContext(ctx), config, event.prompt);
    }
    let curationMessage: Awaited<ReturnType<typeof runHeuristicCuration>>["message"];
    if (event.messageType === "user") {
      try {
        const curation = await runHeuristicCuration({
          ctx,
          prompt: event.prompt,
          config,
          sessionDomains,
          domainStores,
          pendingWrites,
          changeLog,
          provenance,
          quarantine,
          onChanged: async (currentCtx) => {
            await refreshStatus(currentCtx);
          },
        });
        curationMessage = curation.message;
      } catch (error) {
        ctx.ui.notify(
          `[pi-dual-mem] Curation failed: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
      }
    }
    // A handler that ran before this extension may have returned { systemPrompt };
    // pi then freezes that text in forceSystemPrompt and later section changes are
    // not rendered. Append our sections to the frozen text and freeze it again.
    const frozen = event.systemPromptOptions.forceSystemPrompt;
    let systemPrompt: string | undefined;
    if (typeof frozen === "string") {
      // Append only what the frozen text lacks, so a second copy of this extension or an
      // earlier handler that already rendered these sections does not duplicate them.
      const rendered = renderSectionsForPrompt(sectionsMissingFrom(frozen, sections));
      if (rendered !== "") {
        systemPrompt = frozen === "" ? rendered : `${frozen}\n\n${rendered}`;
      }
    }
    if (systemPrompt !== undefined) {
      return curationMessage === undefined
        ? { systemPrompt }
        : { systemPrompt, message: curationMessage };
    }
    if (curationMessage !== undefined) return { message: curationMessage };
  });

  pi.on("session_compact", async (_event, ctx) => {
    ensureConfig();
    await snapshots.refresh(ctx);
    clearRecallQuery();
    await debugLog("session", "session_compact", ctx, { pending: pendingWrites.list().length });
    await refreshStatus(ctx).catch(() => {});
  });

  pi.on("session_tree", async (_event, ctx) => {
    ensureConfig();
    sessionDomains = readSessionDomains(
      ctx.sessionManager.getBranch(),
      ctx.sessionManager.getSessionId(),
    );
    applyConfig(config);
    // Navigating the tree can switch branches; the next turn must select the
    // snapshot stored on the new branch instead of reusing the cache.
    snapshots.reset();
    clearRecallQuery();
    captureObserver.resetSession();
    triggers.cancelSessionEnd();
    await debugLog("session", "session_tree", ctx, { pending: pendingWrites.list().length });
    await refreshStatus(ctx).catch(() => {});
  });

  pi.on("message_end", async (event, ctx) => {
    await captureObserver.observeAssistantMessage(
      captureContext(ctx),
      ensureConfig(),
      event.message,
    );
  });
  pi.on("tool_execution_start", async (event) => {
    captureObserver.observeToolStart(event.toolCallId, event.toolName, event.args);
  });
  pi.on("tool_execution_end", async (event, ctx) => {
    await captureObserver.observeToolEnd(captureContext(ctx), ensureConfig, event);
  });

  pi.on("agent_settled", async (_event, ctx) => {
    const activeConfig = ensureConfig();
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: activeConfig.projectKey,
      aliases: activeConfig.projectAliases,
    }).catch(() => undefined);
    if (captureProject !== undefined) {
      const activity = await readSessionEndActivity(ctx, captureProject.projectKey).catch(
        () => undefined,
      );
      if (activity !== undefined) {
        await activityStore
          .recordSettled({
            projectKey: captureProject.projectKey,
            sessionId: ctx.sessionManager.getSessionId(),
            activityKey: activity.activityKey,
            captureCount: activity.captureCount,
            ...(options.now === undefined ? {} : { now: options.now }),
          })
          .catch(() => undefined);
      }
    }
    triggers.noteAgentSettled(ctx);
    await sharedState.pollNow(ctx).catch(() => undefined);
    await debugLog("session", "agent_settled", ctx, { pending: pendingWrites.list().length });
  });

  const writeOptions = {
    writePolicy: () => config.writePolicy,
    pendingWrites,
    changeLog,
    ensureConfig,
  };
  pi.registerTool(
    createUpsertTool({
      domainStores,
      layout: domainLayout,
      agentDir,
      provenance,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createDeleteTool({
      domainStores,
      usage,
      provenance,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(
    createMoveTool({
      domainStores,
      usage,
      provenance,
      onChanged: refreshStatus,
      ...writeOptions,
    }),
  );
  pi.registerTool(createReadTool({ domainStores, ensureConfig, usage, provenance }));
  pi.registerTool(
    createCreateDomainTool({
      ensureConfig,
      onChanged: refreshStatus,
      userConfigPath: userConfigPath(agentDir),
    }),
  );
  pi.registerTool(
    createUpdateDomainTool({
      ensureConfig,
      onChanged: refreshStatus,
      userConfigPath: userConfigPath(agentDir),
    }),
  );
  pi.registerTool(createListDomainsTool({ layout: domainLayout, ensureConfig }));
  pi.registerTool(createListMemoriesTool({ domainStores, ensureConfig, usage, provenance }));
  pi.registerTool(createListPendingTool({ ensureConfig }));

  const dreamControl = createDreamControl<ExtensionCommandContext>({
    ensureConfig,
    userConfigPath: userConfigPath(agentDir),
    resolveCaptureProject,
    loadJournal:
      options.loadDreamJournal ??
      ((dataDir, projectKey, mode) =>
        loadDurableDreamJournal(dataDir, projectKey, mode === undefined ? {} : { mode })),
    projectStateStore,
    runtime,
    triggers: {
      startManualDream: triggers.startManualDream,
      beginReset: triggers.beginReset,
      endReset: triggers.endReset,
      hasPendingTrigger: triggers.hasPendingTrigger,
    },
    acquireDreamLock: (projectKey, sessionId) =>
      captureStore.acquireDreamLock(projectKey, sessionId),
    notify: (ctx, message, type) => ctx.ui.notify(message, type),
    now: currentDate,
    coordinatorTtlMs: options.coordinatorTtlMs ?? DREAM_COORDINATOR_TTL_MS,
  });

  registerMemoryCommand(pi, {
    domainStores,
    layout: domainLayout,
    usage,
    provenance,
    quarantine,
    snapshots,
    changeLog,
    pendingWrites,
    reviewStore,
    captureStore,
    coordinatorStore,
    projectStateStore,
    manualRequestStore,
    scheduleStore: nightlyStore,
    sessionEndStore,
    feedbackStore,
    loadDoctorConfig: (cwd) => {
      const next = loadConfig({ agentDir, cwd, readOnly: true });
      configureStores(next);
      return next;
    },
    pendingReview,
    onChanged: refreshStatus,
    ensureConfig,
    userConfigPath: userConfigPath(agentDir),
    captureStatus: readCaptureStatus,
    onSessionDomainsChanged: async (domains, _ctx) => {
      ensureConfig();
      sessionDomains = domains;
      applyConfig(config);
    },
    dream: dreamControl.dream,
    dreamSay: dreamControl.dreamSay,
    dreamRetry: dreamControl.dreamRetry,
    dreamReset: dreamControl.dreamReset,
    isDreamRunning: () => runtime.isRunning(),
    now: currentDate,
    dreamStateTtlMs: options.coordinatorTtlMs ?? DREAM_PROJECT_STATE_TTL_MS,
  });
}
