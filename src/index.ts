/**
 * pi-dual-mem: a global memory store shared across projects and a project
 * memory store isolated to the current repository. This entry registers the
 * prompt sections, the snapshot lifecycle, the memory tools and `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { hostname as osHostname } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { BundleStore } from "./bundle-store.js";
import { indexCapacity } from "./capacity.js";
import {
  type CaptureAppendInput,
  CaptureStore,
  captureToolError,
  captureToolPath,
  resolveCaptureProject,
} from "./capture-store.js";
import { ChangeLog } from "./changes.js";
import { registerMemoryCommand } from "./commands/memory.js";
import {
  DEFAULT_CAPTURE_WINDOW,
  type DreamModelConfig,
  type DualMemConfig,
  legacySettingsWarning,
  loadConfig,
  userConfigPath,
} from "./config.js";
import { runHeuristicCuration } from "./curate.js";
import { type DebugModule, debugLogger } from "./debug.js";
import { DomainLayout } from "./domain-store.js";
import { DomainStores } from "./domain-stores.js";
import {
  type DreamJournalEntry,
  type DreamProgress,
  type DreamRunRuntime,
  runDream,
} from "./dream.js";
import {
  DreamProjectActivityStore,
  type DreamRerunRequest,
  DreamRerunRequestStore,
} from "./dream-activity.js";
import {
  DREAM_COORDINATOR_HEARTBEAT_MS,
  DREAM_COORDINATOR_RETRY_MS,
  DREAM_COORDINATOR_TTL_MS,
  DreamCoordinator,
  DreamCoordinatorStore,
} from "./dream-coordinator.js";
import { createDurableDreamModels, openDurableDreamRuntime } from "./dream-durable.js";
import {
  analyzeDreamInputs,
  applyNightlyOutcome,
  NightlyDreamScheduler,
  type NightlyScheduleState,
  NightlyScheduleStore,
} from "./dream-nightly.js";
import { createBundleDreamProposalService } from "./dream-proposals.js";
import {
  computeSessionEndActivityKey,
  DREAM_SESSION_END_DEBOUNCE_MS,
  DREAM_SESSION_END_MIN_INTERVAL_MS,
  SessionEndDreamScheduler,
  type SessionEndDreamState,
  SessionEndDreamStateStore,
} from "./dream-session-end.js";
import {
  DREAM_PROJECT_STATE_TTL_MS,
  DREAM_PROJECT_STATE_VERSION,
  type DreamManualRequest,
  DreamManualRequestStore,
  type DreamProjectActiveState,
  type DreamProjectCounts,
  type DreamProjectLastState,
  type DreamProjectOutcome,
  type DreamProjectState,
  DreamProjectStateStore,
  projectStateProgress,
} from "./dream-state.js";
import { createDreamToolExtension, type DreamToolState } from "./dream-tools.js";
import { loadDurableDreamJournal } from "./dream-view.js";
import type { EntryRecord } from "./entry-file.js";
import { memorySections, renderSectionsForPrompt, sectionsMissingFrom } from "./injection.js";
import { applyInjectionBudgetWithKept, collectSections } from "./injection-budget.js";
import { findLegacyMemoryTools, legacyMemoryWarning } from "./legacy-memory.js";
import {
  formatPendingSummary,
  type PendingSummary,
  PendingWrites,
  pendingCounts,
  reconcileSharedPending,
} from "./pending.js";
import { createSharedPendingWrite } from "./pending-reconcile.js";
import { encodeProjectKey } from "./project-key.js";
import { ProvenanceStore } from "./provenance.js";
import { ProvisionalStore } from "./provisional-store.js";
import { QuarantineStore } from "./quarantine.js";
import {
  buildRecall,
  RECALL_CUSTOM_TYPE,
  RECALL_QUERY_MAX_CHARS,
  type RecallBuildResult,
} from "./recall.js";
import { readPendingSummary } from "./recall-pending.js";
import { ReviewStore } from "./review-store.js";
import { readSessionDomains, resolveActiveDomains } from "./session-domains.js";
import { SnapshotService } from "./snapshot.js";
import { createCreateDomainTool } from "./tools/create-domain.js";
import { createDeleteTool } from "./tools/delete.js";
import { createListDomainsTool } from "./tools/list-domains.js";
import { createListMemoriesTool } from "./tools/list-memories.js";
import { createListPendingTool } from "./tools/list-pending.js";
import { createMoveTool } from "./tools/move.js";
import { createReadTool } from "./tools/read.js";
import { createUpsertTool } from "./tools/upsert.js";
import { PanelWidget } from "./ui/panel-widget.js";
import {
  normalizeRecallCardData,
  RECALL_ENTRY_TYPE,
  type RecallCardData,
  renderRecallCard,
} from "./ui/recall-card.js";
import { type ExpandedStatus, type FoldedStatus, MUTED_COLOR } from "./ui/status-widget.js";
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
}

interface DreamLockedResult {
  ok: boolean;
  reportPath?: string;
  error?: string;
  overlap?: boolean;
  cancelled?: boolean;
}

interface ActiveDreamRun {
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
  promise?: Promise<DreamLockedResult>;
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
  const provisionalStore = new ProvisionalStore(config.dataDir);
  const bundleStore = new BundleStore(config.dataDir);
  const reviewStore = new ReviewStore(config.dataDir);
  const coordinatorStore = new DreamCoordinatorStore(config.dataDir);
  const projectStateStore = new DreamProjectStateStore(config.dataDir);
  const manualRequestStore = new DreamManualRequestStore(config.dataDir);
  const nightlyStore = new NightlyScheduleStore(config.dataDir);
  const sessionEndStore = new SessionEndDreamStateStore(config.dataDir);
  const activityStore = new DreamProjectActivityStore(config.dataDir);
  const rerunStore = new DreamRerunRequestStore(config.dataDir);
  const feedbackStore = new WorkModeFeedbackStore(config.dataDir);
  let nightlyContext: ExtensionContext | undefined;
  let coordinator: DreamCoordinator | undefined;
  let coordinatorProjectKey: string | undefined;
  const pendingWrites = new PendingWrites();
  let dreamRunning = false;
  let activeDreamRun: ActiveDreamRun | undefined;
  let liveDreamSteer:
    | { readonly projectKey: string; readonly steer: (text: string) => Promise<void> }
    | undefined;
  let processPendingTriggers: (ctx: ExtensionContext) => Promise<void> = async () => undefined;
  let processTriggersInFlight: Promise<void> | undefined;
  let processTriggersAgain = false;
  let stateWriteQueue: Promise<void> = Promise.resolve();
  let shuttingDown = false;
  const backgroundTasks = new Set<Promise<unknown>>();
  const trackBackground = (promise: Promise<unknown>): void => {
    const tracked = promise.catch(() => undefined);
    backgroundTasks.add(tracked);
    void tracked.then(() => {
      backgroundTasks.delete(tracked);
    });
  };
  let sharedStateProjectKey: string | undefined;
  let sharedStateCacheKey: string | undefined;
  let sharedStateCache: DreamProjectState | undefined;
  let sharedStatePollTimer: ReturnType<typeof setInterval> | undefined;
  let captureWarningShown = false;
  // Minimal start state per tool call: never the full argument object, and
  // bounded so a long session cannot grow it without limit.
  const toolStarts = new Map<string, { toolName: string; path?: string }>();
  const TOOL_STARTS_LIMIT = 2048;
  const clearToolStarts = (): void => {
    toolStarts.clear();
  };

  const recordCapture = async (
    ctx: ExtensionContext,
    active: DualMemConfig,
    input: CaptureAppendInput,
  ): Promise<void> => {
    try {
      const project = await resolveCaptureProject(ctx.cwd, {
        projectKey: active.projectKey,
        aliases: active.projectAliases,
      });
      const result = await captureStore.append(project, ctx.sessionManager.getSessionId(), input);
      debugLogger.log("capture", "append", {
        kind: input.kind,
        ok: result.ok,
        ...(result.ok ? {} : { reason: result.reason }),
      });
      if (
        !result.ok &&
        result.reason !== "empty" &&
        result.reason !== "duplicate" &&
        !captureWarningShown
      ) {
        captureWarningShown = true;
        const detail =
          result.rule !== undefined
            ? ` (${result.rule})`
            : result.message !== undefined
              ? `: ${result.message}`
              : "";
        ctx.ui.notify(`[pi-dual-mem] Capture skipped: ${result.reason}${detail}`, "warning");
      }
    } catch (error) {
      if (captureWarningShown) return;
      debugLogger.log("capture", "append", { kind: input.kind, ok: false, reason: "exception" });
      captureWarningShown = true;
      ctx.ui.notify(
        `[pi-dual-mem] Capture failed: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
    }
  };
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
    provisionalStore.configure(next.dataDir);
    bundleStore.configure(next.dataDir);
    reviewStore.configure(next.dataDir);
    nightlyStore.configure(next.dataDir);
    coordinatorStore.configure(next.dataDir);
    projectStateStore.configure(next.dataDir);
    sharedStateProjectKey = undefined;
    sharedStateCacheKey = undefined;
    sharedStateCache = undefined;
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
    config = next;
    configLoaded = true;
    configSignature = JSON.stringify(next);
    recallCache = undefined;
    configureStores(next);
    debugLogger.configure({ enabled: next.debug.enabled, path: next.debug.path });
    debugLogger.log("config", "resolved", configSnapshot(next));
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

  const readCaptureStatus = async (ctx: ExtensionContext) => {
    const activeConfig = ensureConfig();
    const project = await resolveCaptureProject(ctx.cwd, {
      projectKey: activeConfig.projectKey,
      aliases: activeConfig.projectAliases,
    }).catch(() => undefined);
    if (project === undefined) return undefined;
    const [captures, provisional] = await Promise.all([
      captureStore
        .counts(project.projectKey, activeConfig.capture?.window ?? DEFAULT_CAPTURE_WINDOW)
        .catch(() => undefined),
      provisionalStore.counts(project.projectKey).catch(() => undefined),
    ]);
    if (captures === undefined || provisional === undefined) return undefined;
    return {
      active: captures.active,
      outsideWindow: captures.outsideWindow,
      refused: provisional.refused,
    };
  };
  const snapshots = new SnapshotService(
    pi,
    async (ctx: ExtensionContext) => {
      const activeConfig = ensureConfig();
      const sections = await collectSections(domainLayout, domainStores, ctx, provenance);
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
  const sharedProgressForPanel = (): DreamProgress | undefined => {
    const projectKey = coordinatorProjectKey ?? sharedStateProjectKey;
    if (projectKey === undefined || sharedStateCacheKey !== projectKey) return undefined;
    return projectStateProgress(sharedStateCache, {
      now: options.now?.() ?? new Date(),
      ttlMs: options.coordinatorTtlMs ?? DREAM_PROJECT_STATE_TTL_MS,
    });
  };
  const panelProgress = (): DreamProgress | undefined =>
    currentProgress ?? sharedProgressForPanel();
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
    currentProgress = undefined;
    progressExpanded = false;
    renderPanel(ctx);
  };
  const selectSharedProject = (projectKey: string): void => {
    if (sharedStateProjectKey !== projectKey) {
      sharedStateCacheKey = undefined;
      sharedStateCache = undefined;
    }
    sharedStateProjectKey = projectKey;
  };
  const loadSharedDreamState = async (projectKey = sharedStateProjectKey): Promise<void> => {
    if (projectKey === undefined) return;
    if (sharedStateProjectKey !== projectKey) selectSharedProject(projectKey);
    const loaded = await projectStateStore.load(projectKey).catch(() => undefined);
    const settled = await settleLoadedSharedState(projectKey, loaded);
    if (sharedStateProjectKey !== projectKey) return;
    sharedStateCacheKey = projectKey;
    sharedStateCache = settled;
  };
  const reconcilePending = async (
    ctx: ExtensionContext,
  ): Promise<{ ok: boolean; projectKey?: string }> => {
    const activeConfig = ensureConfig();
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: activeConfig.projectKey,
      aliases: activeConfig.projectAliases,
    }).catch(() => undefined);
    if (captureProject === undefined) return { ok: false };
    selectSharedProject(captureProject.projectKey);
    const ok = await reconcileSharedPending(
      provisionalStore,
      captureProject.projectKey,
      pendingWrites,
      (candidate) =>
        createSharedPendingWrite(candidate, {
          ctx,
          getConfig: ensureConfig,
          domainStores,
          changeLog,
          provenance,
          usage,
          onChanged: refreshStatus,
          provisionalStore,
        }),
    ).catch(() => false);
    const counts = pendingCounts(pendingWrites.list());
    await debugLog("session", "pending_reconcile", ctx, {
      ok,
      shared: counts.shared,
      local: counts.local,
    });
    return { ok, projectKey: captureProject.projectKey };
  };
  const refreshStatus = async (ctx: ExtensionContext): Promise<void> => {
    const activeConfig = ensureConfig();
    const reconciled = await reconcilePending(ctx).catch(() => undefined);
    await loadSharedDreamState();
    const capture = await readCaptureStatus(ctx).catch(() => undefined);
    const summary = await readPendingSummary(activeConfig, reconciled?.projectKey, pendingWrites);
    const status = await buildStatus(
      domainStores,
      ctx,
      activeConfig.indexCharLimit,
      summary,
      capture,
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
  const pollSharedDreamState = async (ctx: ExtensionContext): Promise<void> => {
    const projectKey = coordinatorProjectKey ?? sharedStateProjectKey;
    if (projectKey === undefined) return;
    const before = JSON.stringify(sharedProgressForPanel());
    const loaded = await projectStateStore.load(projectKey).catch(() => undefined);
    if ((coordinatorProjectKey ?? sharedStateProjectKey) !== projectKey) return;
    const settled = await settleLoadedSharedState(projectKey, loaded);
    if ((coordinatorProjectKey ?? sharedStateProjectKey) !== projectKey) return;
    sharedStateProjectKey = projectKey;
    sharedStateCacheKey = projectKey;
    sharedStateCache = settled;
    if (JSON.stringify(sharedProgressForPanel()) !== before) renderPanel(ctx);
  };
  const stopSharedStatePoll = (): void => {
    if (sharedStatePollTimer === undefined) return;
    clearInterval(sharedStatePollTimer);
    sharedStatePollTimer = undefined;
  };
  const startSharedStatePoll = (ctx: ExtensionContext): void => {
    stopSharedStatePoll();
    const intervalMs = options.dreamStatePollMs ?? 1_000;
    if (intervalMs <= 0) return;
    sharedStatePollTimer = setInterval(() => {
      void pollSharedDreamState(ctx).catch(() => undefined);
    }, intervalMs);
    sharedStatePollTimer.unref?.();
  };
  const readDreamFingerprintLibraries = async (ctx: ExtensionContext) => {
    const libraries = (await domainStores.resolveAll(ctx)).filter(
      (library) => library.location !== "profile",
    );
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
  const currentDate = (): Date => options.now?.() ?? new Date();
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
  const enqueueStateWrite = (task: () => Promise<void>): Promise<void> => {
    const next = stateWriteQueue.then(task, task).catch(() => undefined);
    stateWriteQueue = next;
    return next;
  };
  /** Settle a stale active record into last, leader only, serialized with state writes. */
  const settleLoadedSharedState = async (
    projectKey: string,
    loaded: DreamProjectState | undefined,
  ): Promise<DreamProjectState | undefined> => {
    if (loaded?.active === undefined) return loaded;
    if (coordinator === undefined || !coordinator.isLeader()) return loaded;
    const now = options.now?.() ?? new Date();
    const ttlMs = options.coordinatorTtlMs ?? DREAM_PROJECT_STATE_TTL_MS;
    if (projectStateProgress(loaded, { now, ttlMs })?.outcome !== "interrupted") return loaded;
    let settled: DreamProjectState | undefined;
    await enqueueStateWrite(async () => {
      if (coordinator === undefined || !coordinator.isLeader()) return;
      settled = await projectStateStore.settleStale(projectKey, { now, ttlMs });
    });
    return settled ?? loaded;
  };
  const enqueueActiveState = (run: ActiveDreamRun, progress: DreamProgress): void => {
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
      heartbeatAt: currentDate().toISOString(),
      ...(progress.stage === undefined ? {} : { stage: progress.stage }),
      ...(run.modelLabel === undefined ? {} : { model: run.modelLabel }),
      project: run.projectKey,
      ...(run.domains.length === 0 ? {} : { domains: [...run.domains] }),
      ...projectCountsFromProgress(progress),
      ...(progress.error === undefined ? {} : { error: progress.error }),
      ...(progress.reportPath === undefined ? {} : { reportPath: progress.reportPath }),
    };
    const previousLast =
      sharedStateCacheKey === run.projectKey ? sharedStateCache?.last : undefined;
    sharedStateProjectKey = run.projectKey;
    sharedStateCacheKey = run.projectKey;
    sharedStateCache = {
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey: run.projectKey,
      active,
      ...(previousLast === undefined ? {} : { last: previousLast }),
    };
    void enqueueStateWrite(async () => {
      if (coordinator === undefined || !coordinator.isLeader()) return;
      await projectStateStore.updateActive(run.projectKey, active);
    });
  };
  const finishRunState = async (
    run: ActiveDreamRun,
    outcome: DreamProjectOutcome,
    reportPath: string | undefined,
    error: string | undefined,
  ): Promise<void> => {
    run.finished = true;
    const progress = run.latestProgress;
    const last: DreamProjectLastState = {
      outcome,
      finishedAt: currentDate().toISOString(),
      ...(run.modelLabel === undefined ? {} : { model: run.modelLabel }),
      project: run.projectKey,
      ...(run.domains.length === 0 ? {} : { domains: [...run.domains] }),
      ...projectCountsFromProgress(progress),
      ...((reportPath ?? progress?.reportPath) === undefined
        ? {}
        : { reportPath: reportPath ?? progress?.reportPath }),
      ...((error ?? progress?.error) === undefined ? {} : { error: error ?? progress?.error }),
    };
    const owningCoordinator = coordinator;
    if (owningCoordinator === undefined || !owningCoordinator.isLeader()) return;
    sharedStateProjectKey = run.projectKey;
    sharedStateCacheKey = run.projectKey;
    sharedStateCache = {
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey: run.projectKey,
      last,
    };
    await enqueueStateWrite(async () => {
      if (coordinator !== owningCoordinator || !owningCoordinator.isLeader()) return;
      await projectStateStore.finish(run.projectKey, last);
    });
  };
  const openDreamRuntime = async (
    ctx: ExtensionContext,
    input: {
      readonly config: DualMemConfig;
      readonly projectKey: string;
      readonly model: DreamModelConfig;
    },
  ): Promise<DreamRunRuntime> => {
    if (coordinator === undefined || !coordinator.isLeader()) {
      throw new Error("Dream coordinator lease was lost; another session owns this project.");
    }
    await coordinator.assertLeadership();
    const dreamToolState: DreamToolState = {
      proposals: createBundleDreamProposalService({
        ctx,
        projectKey: input.projectKey,
        dataDir: input.config.dataDir,
        userConfigPath: userConfigPath(agentDir),
        domainStores,
        changeLog,
        onConfigChanged: async () => {
          await refreshStatus(ctx).catch(() => undefined);
        },
      }),
    };
    const contextWindow = ctx.modelRegistry?.find?.(
      input.model.provider,
      input.model.id,
    )?.contextWindow;
    let runtime: Awaited<ReturnType<typeof openDurableDreamRuntime>>;
    try {
      runtime = await (options.openDreamRuntime ?? openDurableDreamRuntime)({
        directory: join(input.config.dataDir, "dream-durable", encodeProjectKey(input.projectKey)),
        projectKey: input.projectKey,
        model: input.model,
        models: createDurableDreamModels(ctx.modelRegistry),
        ...(contextWindow === undefined ? {} : { contextWindow }),
        descriptionLimit: input.config.descriptionCharLimit,
        bodyLimit: input.config.entryBodyCharLimit,
        dreamTools: { state: dreamToolState, createExtension: createDreamToolExtension },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Durable dream runtime unavailable: ${detail}. Install or repair @earendil-works/pi-durable, verify dream.model, and check that the dream data directory is writable. The local dream fallback was removed.`,
      );
    }
    const steer = (text: string): Promise<void> => runtime.steer(text);
    liveDreamSteer = { projectKey: input.projectKey, steer };
    return {
      steer,
      executor: runtime.executor,
      checkpointStore: runtime.checkpointStore,
      journalStore: runtime.journalStore,
      ...(runtime.progressRecord === undefined ? {} : { progressRecord: runtime.progressRecord }),
      resetConversation: () => runtime.resetConversation(),
      close: async () => {
        try {
          await runtime.close();
        } catch (error) {
          ctx.ui.notify(
            `[pi-dual-mem] Durable dream runtime close failed: ${error instanceof Error ? error.message : String(error)}`,
            "warning",
          );
        }
        if (liveDreamSteer?.steer === steer) liveDreamSteer = undefined;
      },
    };
  };
  const runScheduledDream = async (
    ctx: ExtensionContext,
    input: {
      readonly projectKey: string;
      readonly projectRoot: string;
      readonly config: DualMemConfig;
      readonly sessionDomains?: readonly string[];
      readonly previousError?: string;
      readonly request?: string;
      readonly extraNotes?: readonly string[];
      readonly onProgress?: (progress: DreamProgress) => void;
      readonly signal?: AbortSignal;
      readonly notices: Array<{ message: string; type: "info" | "warning" }>;
    },
  ): Promise<Awaited<ReturnType<typeof runDream>>> => {
    const model = input.config.dream?.model ?? null;
    if (model === null) throw new Error("scheduled dream requires dream.model");
    const { notices } = input;
    const lastDreamState =
      sharedStateCacheKey === input.projectKey && sharedStateCache !== undefined
        ? sharedStateCache
        : await projectStateStore.load(input.projectKey).catch(() => undefined);
    try {
      const report = await runDream({
        ctx,
        config: input.config,
        ...(input.sessionDomains === undefined ? {} : { sessionDomains: input.sessionDomains }),
        projectKey: input.projectKey,
        projectRoot: input.projectRoot,
        domainStores,
        captureStore,
        provisionalStore,
        pendingWrites,
        changeLog,
        provenance,
        quarantine,
        usage,
        modelLabel: `${model.provider}/${model.id}`,
        ...(input.previousError === undefined ? {} : { previousError: input.previousError }),
        ...(input.request === undefined ? {} : { request: input.request }),
        ...(lastDreamState?.last === undefined ? {} : { lastDream: lastDreamState.last }),
        ...(input.extraNotes === undefined ? {} : { extraNotes: input.extraNotes }),
        onChanged: refreshStatus,
        onNotice: (message, type) => notices.push({ message, type }),
        ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        openRuntime: () =>
          openDreamRuntime(ctx, {
            config: input.config,
            projectKey: input.projectKey,
            model,
          }),
        assertOwnership: async () => {
          if (coordinator === undefined || !coordinator.isLeader()) {
            throw new Error("Dream coordinator lease was lost; another session owns this project.");
          }
          await coordinator.assertLeadership();
        },
      });
      return report;
    } finally {
      await refreshStatus(ctx).catch(() => undefined);
    }
  };
  const startDreamLocked = (
    ctx: ExtensionContext,
    input: {
      readonly projectKey: string;
      readonly projectRoot: string;
      readonly config: DualMemConfig;
      readonly sessionDomains?: readonly string[];
      readonly previousError?: string;
      readonly request?: string;
      readonly extraNotes?: readonly string[];
      readonly onProgress?: (progress: DreamProgress) => void;
    },
    hooks?: { readonly onStarted?: () => void },
  ):
    | { readonly started: false; readonly result: DreamLockedResult }
    | { readonly started: true; readonly promise: Promise<DreamLockedResult> } => {
    if (dreamRunning) {
      return {
        started: false,
        result: {
          ok: false,
          overlap: true,
          error: "Dream is already running for this project.",
        },
      };
    }
    if (coordinator === undefined || !coordinator.isLeader()) {
      return {
        started: false,
        result: {
          ok: false,
          overlap: true,
          error: "Dream is coordinated by another session for this project.",
        },
      };
    }
    dreamRunning = true;
    const controller = new AbortController();
    const model = input.config.dream?.model ?? null;
    const modelLabel = model === null ? undefined : `${model.provider}/${model.id}`;
    const domains = resolveActiveDomains(input.config, input.sessionDomains);
    const run: ActiveDreamRun = {
      runId: randomUUID(),
      projectKey: input.projectKey,
      sessionId: ctx.sessionManager.getSessionId(),
      startedAt: currentDate().toISOString(),
      ...(modelLabel === undefined ? {} : { modelLabel }),
      domains,
      controller,
      ownsLock: false,
      interrupted: false,
      finished: false,
    };
    activeDreamRun = run;
    const initialProgress: DreamProgress = {
      outcome: "running",
      stage: "scanning",
      ...(modelLabel === undefined ? {} : { model: modelLabel }),
      project: input.projectKey,
    };
    run.latestProgress = initialProgress;
    showDreamProgress(ctx, initialProgress);
    const notices: Array<{ message: string; type: "info" | "warning" }> = [];
    const promise = (async (): Promise<DreamLockedResult> => {
      await refreshStatus(ctx).catch(() => undefined);
      let outcome: DreamProjectOutcome = "failed";
      let reportPath: string | undefined;
      let errorMessage: string | undefined;
      let lockContention = false;
      try {
        const report = await runScheduledDream(ctx, {
          ...input,
          notices,
          signal: controller.signal,
          onProgress: (progress) => {
            run.latestProgress = progress;
            if (progress.outcome === "running") {
              run.ownsLock = true;
              enqueueActiveState(run, progress);
            }
            showDreamProgress(ctx, progress);
            input.onProgress?.(progress);
          },
        });
        lockContention =
          report.lockContention === true ||
          (report.ok === false &&
            report.error !== undefined &&
            report.error.includes("already running"));
        if (lockContention) {
          const busyProgress: DreamProgress = {
            ...initialProgress,
            outcome: "running",
            error: report.error ?? "Dream is already running in another session.",
          };
          run.latestProgress = busyProgress;
          showDreamProgress(ctx, busyProgress);
          return {
            ok: false,
            overlap: true,
            ...(report.error === undefined ? {} : { error: report.error }),
          };
        }
        reportPath = report.reportPath;
        errorMessage = report.error;
        if (run.interrupted) outcome = "interrupted";
        else if (controller.signal.aborted || report.cancelled === true) outcome = "cancelled";
        else if (report.ok) outcome = "completed";
        else outcome = "failed";
        return {
          ok: report.ok,
          ...(report.cancelled === true ? { cancelled: true } : {}),
          ...(report.reportPath === undefined ? {} : { reportPath: report.reportPath }),
          ...(report.error === undefined ? {} : { error: report.error }),
          ...(lockContention ? { overlap: true } : {}),
        };
      } catch (error) {
        const aborted =
          run.interrupted ||
          controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError");
        const message = aborted
          ? "Dream cancelled."
          : error instanceof Error
            ? error.message
            : String(error);
        errorMessage = message;
        outcome = run.interrupted ? "interrupted" : aborted ? "cancelled" : "failed";
        const failedProgress: DreamProgress = {
          outcome: aborted ? "skipped" : "failed",
          error: message,
          ...(modelLabel === undefined ? {} : { model: modelLabel }),
          project: input.projectKey,
        };
        run.latestProgress = failedProgress;
        showDreamProgress(ctx, failedProgress);
        return {
          ok: false,
          ...(aborted ? { cancelled: true } : {}),
          error: message,
        };
      } finally {
        if (!lockContention) {
          await finishRunState(run, outcome, reportPath, errorMessage).catch(() => undefined);
        }
        clearDreamProgress(ctx);
        if (activeDreamRun === run) activeDreamRun = undefined;
        dreamRunning = false;
        await refreshStatus(ctx).catch(() => undefined);
        for (const notice of notices) ctx.ui.notify(notice.message, notice.type);
      }
    })();
    run.promise = promise;
    hooks?.onStarted?.();
    return { started: true, promise };
  };
  const runLockedDream = async (
    ctx: ExtensionContext,
    input: {
      readonly projectKey: string;
      readonly projectRoot: string;
      readonly config: DualMemConfig;
      readonly previousError?: string;
      readonly request?: string;
      readonly extraNotes?: readonly string[];
      readonly onProgress?: (progress: DreamProgress) => void;
    },
  ): Promise<DreamLockedResult> => {
    const started = startDreamLocked(ctx, input);
    if (!started.started) return started.result;
    return started.promise;
  };
  const restoreTriggerClaims = async (
    projectKey: string,
    manualRequest: DreamManualRequest | undefined,
    rerunRequest: DreamRerunRequest | undefined,
  ): Promise<void> => {
    if (manualRequest !== undefined) {
      await manualRequestStore
        .enqueue({
          projectKey,
          sessionId: manualRequest.sessionId,
          ...(manualRequest.domains === undefined ? {} : { domains: manualRequest.domains }),
          ...(manualRequest.previousError === undefined
            ? {}
            : { previousError: manualRequest.previousError }),
          ...(manualRequest.request === undefined ? {} : { request: manualRequest.request }),
          ...(options.now === undefined ? {} : { now: options.now }),
        })
        .catch(() => false);
    }
    if (rerunRequest !== undefined) {
      await rerunStore.restore(rerunRequest).catch(() => undefined);
    }
  };

  const applySessionEndTriggerOutcome = async (
    projectKey: string,
    preActivityKey: string | undefined,
    result: DreamLockedResult,
    finishedAt: Date,
  ): Promise<void> => {
    if (result.cancelled === true) return;
    await sessionEndStore
      .update(projectKey, (current) => {
        const base: SessionEndDreamState =
          current !== undefined
            ? current
            : {
                version: 2,
                projectKey,
                ...(preActivityKey === undefined ? {} : { lastActivityKey: preActivityKey }),
              };
        if (result.ok) {
          const lastActivityKey = preActivityKey ?? base.lastActivityKey;
          return {
            version: 2,
            projectKey,
            lastAttemptAt: finishedAt.toISOString(),
            lastSuccessAt: finishedAt.toISOString(),
            ...(lastActivityKey === undefined ? {} : { lastActivityKey }),
            ...(result.reportPath === undefined ? {} : { lastReportPath: result.reportPath }),
          };
        }
        return {
          ...base,
          version: 2,
          projectKey,
          lastAttemptAt: finishedAt.toISOString(),
          lastError: result.error ?? "session-end dream failed",
        };
      })
      .catch(() => undefined);
  };

  const applyNightlyTriggerOutcome = async (
    ctx: ExtensionContext,
    projectKey: string,
    at: string,
    result: DreamLockedResult,
    finishedAt: Date,
  ): Promise<void> => {
    if (result.cancelled === true) return;
    const existing = await nightlyStore.load(projectKey).catch(() => undefined);
    if (existing === undefined) return;
    if (result.ok) {
      const stats = await readNightlyStats(ctx, projectKey).catch(() => undefined);
      await nightlyStore
        .update(projectKey, (latest) => {
          const base: NightlyScheduleState = latest ?? existing;
          return applyNightlyOutcome(base, at, finishedAt, {
            kind: "success",
            fingerprint: stats?.fingerprint ?? base.lastFingerprint ?? "",
            ...(result.reportPath === undefined ? {} : { reportPath: result.reportPath }),
          });
        })
        .catch(() => undefined);
      return;
    }
    await nightlyStore
      .update(projectKey, (latest) => {
        const base: NightlyScheduleState = latest ?? existing;
        return applyNightlyOutcome(base, at, finishedAt, {
          kind: "failure",
          error: result.error ?? "nightly dream failed",
        });
      })
      .catch(() => undefined);
  };

  const runPendingTriggers = async (ctx: ExtensionContext): Promise<boolean> => {
    if (shuttingDown) return false;
    if (coordinator === undefined || !coordinator.isLeader() || dreamRunning) return false;
    const active = ensureConfig();
    const model = active.dream?.model ?? null;
    if (model === null) return false;
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: active.projectKey,
      aliases: active.projectAliases,
    }).catch(() => undefined);
    if (captureProject === undefined) return false;
    const projectKey = captureProject.projectKey;
    const now = currentDate();
    const manualPeek = await manualRequestStore.load(projectKey).catch(() => undefined);
    const rerunPeek = await rerunStore.load(projectKey).catch(() => undefined);
    if (manualPeek === undefined && rerunPeek === undefined) return false;
    const reasons = new Set(rerunPeek?.reasons ?? []);
    const marker = await activityStore.load(projectKey).catch(() => undefined);
    const sessionEndState = await sessionEndStore.load(projectKey).catch(() => undefined);
    const debounceMs = options.sessionEndDebounceMs ?? DREAM_SESSION_END_DEBOUNCE_MS;
    const minIntervalMs = options.sessionEndMinIntervalMs ?? DREAM_SESSION_END_MIN_INTERVAL_MS;
    const quietElapsed = marker === undefined || Date.now() >= marker.observedAtMs + debounceMs;
    const lastAttempt = sessionEndState?.lastAttemptAt;
    const cooled =
      lastAttempt === undefined ||
      !Number.isFinite(Date.parse(lastAttempt)) ||
      now.getTime() - Date.parse(lastAttempt) >= minIntervalMs;
    const sessionEndChanged =
      marker !== undefined &&
      active.dream?.sessionEnd?.enabled === true &&
      (sessionEndState === undefined || sessionEndState.lastActivityKey !== marker.activityKey);
    const manualRequested = manualPeek !== undefined;

    let sessionEndReason = false;
    if (sessionEndChanged) {
      if (reasons.has("session-end")) {
        if (manualRequested) sessionEndReason = true;
        else if (quietElapsed && cooled) sessionEndReason = true;
        else return false;
      } else if (manualRequested) {
        sessionEndReason = true;
      }
    }

    const nightlyEnabled = active.dream?.nightly?.enabled === true;
    const nightlyState = nightlyEnabled
      ? await nightlyStore.load(projectKey).catch(() => undefined)
      : undefined;
    const nightlyDue =
      nightlyState !== undefined && Date.parse(nightlyState.nextRunAt) <= now.getTime();
    const nightlyReason =
      nightlyEnabled &&
      nightlyDue &&
      (reasons.has("nightly") || manualRequested) &&
      nightlyState !== undefined;

    if (!manualRequested && !sessionEndReason && !nightlyReason) {
      if (rerunPeek !== undefined) await rerunStore.take(projectKey).catch(() => undefined);
      return false;
    }

    const manualRequest =
      manualPeek === undefined
        ? undefined
        : await manualRequestStore.take(projectKey).catch(() => undefined);
    const rerunRequest =
      rerunPeek === undefined
        ? undefined
        : await rerunStore.take(projectKey).catch(() => undefined);
    if (manualRequest === undefined && rerunRequest === undefined) return false;
    if (coordinator === undefined || !coordinator.isLeader() || dreamRunning) {
      await restoreTriggerClaims(projectKey, manualRequest, rerunRequest);
      return false;
    }

    const preActivityKey = sessionEndReason ? marker?.activityKey : undefined;
    const nightlyAt = nightlyReason ? active.dream?.nightly?.at : undefined;
    const started = startDreamLocked(ctx, {
      projectKey,
      projectRoot: captureProject.root,
      config: active,
      ...(manualRequest?.domains === undefined ? {} : { sessionDomains: manualRequest.domains }),
      ...(manualRequest?.previousError !== undefined
        ? { previousError: manualRequest.previousError }
        : nightlyReason && nightlyState?.lastError !== undefined
          ? { previousError: nightlyState.lastError }
          : {}),
      ...(manualRequest?.request === undefined ? {} : { request: manualRequest.request }),
    });
    if (!started.started) {
      await restoreTriggerClaims(projectKey, manualRequest, rerunRequest);
      return false;
    }
    if (manualRequest !== undefined) {
      ctx.ui.notify(`[pi-dual-mem] Dream started using ${model.provider}/${model.id}.`, "info");
    }
    trackBackground(
      started.promise
        .then(async (result) => {
          if (result.overlap === true) {
            await restoreTriggerClaims(projectKey, manualRequest, rerunRequest);
            return;
          }
          if (coordinator === undefined || !coordinator.isLeader()) {
            await restoreTriggerClaims(projectKey, manualRequest, rerunRequest);
            return;
          }
          const finishedAt = currentDate();
          if (sessionEndReason) {
            await applySessionEndTriggerOutcome(projectKey, preActivityKey, result, finishedAt);
          }
          if (nightlyReason && nightlyAt !== undefined) {
            await applyNightlyTriggerOutcome(ctx, projectKey, nightlyAt, result, finishedAt);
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
          if (coordinator?.isLeader() === true) void processPendingTriggers(ctx);
        }),
    );
    return true;
  };

  processPendingTriggers = (ctx: ExtensionContext): Promise<void> => {
    if (shuttingDown) return Promise.resolve();
    if (processTriggersInFlight !== undefined) {
      processTriggersAgain = true;
      return processTriggersInFlight;
    }
    const run = (async () => {
      try {
        do {
          processTriggersAgain = false;
          const started = await runPendingTriggers(ctx);
          if (started) break;
        } while (processTriggersAgain);
      } finally {
        processTriggersInFlight = undefined;
      }
    })().catch(() => undefined);
    processTriggersInFlight = run;
    trackBackground(run);
    return run;
  };
  const stopSchedulerLeadership = (interruptActive: boolean): void => {
    nightlyContext = undefined;
    sessionEndScheduler.stop();
    nightlyScheduler.stop();
    if (!interruptActive) return;
    const run = activeDreamRun;
    if (run === undefined || run.finished) return;
    run.interrupted = true;
    run.controller.abort();
  };
  const ensureCoordinator = async (
    ctx: ExtensionContext,
    projectKey: string,
  ): Promise<DreamCoordinator> => {
    if (coordinator !== undefined && coordinatorProjectKey === projectKey) return coordinator;
    if (coordinator !== undefined) {
      const previous = coordinator;
      coordinator = undefined;
      coordinatorProjectKey = undefined;
      await previous.stop();
    }
    const created = new DreamCoordinator({
      store: coordinatorStore,
      projectKey,
      sessionId: ctx.sessionManager.getSessionId(),
      ...(options.now === undefined ? {} : { now: options.now }),
      ttlMs: options.coordinatorTtlMs ?? DREAM_COORDINATOR_TTL_MS,
      heartbeatMs: options.coordinatorHeartbeatMs ?? DREAM_COORDINATOR_HEARTBEAT_MS,
      retryMs: options.coordinatorRetryMs ?? DREAM_COORDINATOR_RETRY_MS,
      onBecomeLeader: async () => {
        nightlyContext = ctx;
        nightlyScheduler.start(ctx);
        void loadSharedDreamState(projectKey).catch(() => undefined);
        await sessionEndScheduler.prepare(ctx).catch(() => undefined);
        void processPendingTriggers(ctx).catch(() => undefined);
      },
      onHeartbeat: () => {
        const run = activeDreamRun;
        if (run !== undefined && run.latestProgress !== undefined) {
          enqueueActiveState(run, run.latestProgress);
        }
        void processPendingTriggers(ctx).catch(() => undefined);
      },
      onLeadershipEnded: (reason) => {
        stopSchedulerLeadership(reason === "lost");
      },
    });
    coordinator = created;
    coordinatorProjectKey = projectKey;
    return created;
  };

  const nightlyScheduler = new NightlyDreamScheduler({
    store: nightlyStore,
    getConfig: () => ensureConfig(),
    getContext: () => nightlyContext,
    getProject: resolveCurrentProject,
    analyze: readNightlyStats,
    isBusy: () => dreamRunning,
    canWriteState: () => coordinator?.isLeader() === true,
    rerunStore,
    onTrigger: () => {
      const ctx = nightlyContext;
      if (ctx !== undefined) void processPendingTriggers(ctx).catch(() => undefined);
    },
    run: (ctx, input) => runLockedDream(ctx, input),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.nightlyPollMs === undefined ? {} : { pollMs: options.nightlyPollMs }),
  });
  const sessionEndScheduler = new SessionEndDreamScheduler({
    store: sessionEndStore,
    getConfig: () => ensureConfig(),
    getProject: resolveCurrentProject,
    analyze: readSessionEndActivity,
    isBusy: () => dreamRunning,
    canWriteState: () => coordinator?.isLeader() === true,
    activityStore,
    rerunStore,
    onTrigger: () => {
      const ctx = nightlyContext;
      if (ctx !== undefined) void processPendingTriggers(ctx).catch(() => undefined);
    },
    run: (ctx, input) => runLockedDream(ctx, input),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.sessionEndDebounceMs === undefined
      ? {}
      : { debounceMs: options.sessionEndDebounceMs }),
    ...(options.sessionEndMinIntervalMs === undefined
      ? {}
      : { minIntervalMs: options.sessionEndMinIntervalMs }),
    ...(options.sessionEndPollMs === undefined ? {} : { pollMs: options.sessionEndPollMs }),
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
    shuttingDown = false;
    snapshots.reset();
    clearRecallQuery();
    domainLayout.clear();
    domainStores.clear();
    captureWarningShown = false;
    clearToolStarts();
    sharedStateProjectKey = undefined;
    sharedStateCacheKey = undefined;
    sharedStateCache = undefined;
    sessionEndScheduler.stop();
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: activeConfig.projectKey,
      aliases: activeConfig.projectAliases,
    }).catch(() => undefined);
    await refreshStatus(ctx).catch(() => {});
    startSharedStatePoll(ctx);
    const projectKeyForCoordinator = captureProject?.projectKey;
    const activeCoordinator =
      projectKeyForCoordinator === undefined
        ? undefined
        : await ensureCoordinator(ctx, projectKeyForCoordinator);
    const leader = activeCoordinator === undefined ? false : await activeCoordinator.start();
    if (leader) {
      nightlyContext = ctx;
      nightlyScheduler.start(ctx);
      await sessionEndScheduler.prepare(ctx).catch(() => undefined);
      void processPendingTriggers(ctx).catch(() => undefined);
    } else {
      nightlyContext = undefined;
      nightlyScheduler.stop();
      sessionEndScheduler.stop();
    }
    await debugLog("session", "session_start", ctx, {
      pending: pendingWrites.list().length,
      capture: await readCaptureStatus(ctx).catch(() => undefined),
    });
  });
  pi.on("session_shutdown", async () => {
    shuttingDown = true;
    sessionEndScheduler.stop();
    stopSharedStatePoll();
    nightlyScheduler.stop();
    nightlyContext = undefined;
    const run = activeDreamRun;
    if (run !== undefined) {
      if (!run.finished) {
        run.interrupted = true;
        run.controller.abort();
      }
      await run.promise?.catch(() => undefined);
    }
    await sessionEndScheduler.drain();
    await nightlyScheduler.drain();
    const current = coordinator;
    coordinator = undefined;
    coordinatorProjectKey = undefined;
    if (current !== undefined) await current.stop();
    for (let round = 0; round < 10; round += 1) {
      const pending = new Set<Promise<unknown>>(backgroundTasks);
      if (processTriggersInFlight !== undefined) pending.add(processTriggersInFlight);
      if (pending.size === 0) break;
      await Promise.allSettled([...pending]);
    }
    await stateWriteQueue.catch(() => undefined);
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
    if (coordinator?.isLeader() === true) {
      sessionEndScheduler.cancel();
      await sessionEndScheduler.prepare(ctx).catch(() => undefined);
    }
    const snapshot = await snapshots.ensure(ctx);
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
      const prompt = event.prompt.trim();
      if (prompt !== "" && !prompt.startsWith("/")) {
        await recordCapture(ctx, config, { kind: "user", text: event.prompt });
      }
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
    captureWarningShown = false;
    clearToolStarts();
    if (coordinator?.isLeader() === true) sessionEndScheduler.cancel();
    await debugLog("session", "session_tree", ctx, { pending: pendingWrites.list().length });
    await refreshStatus(ctx).catch(() => {});
  });

  pi.on("message_end", async (event, ctx) => {
    const active = ensureConfig();
    const capture = active.capture;
    if (event.message.role !== "assistant") return;
    if (capture?.assistant !== true && capture?.thinking !== true) return;
    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    for (const block of event.message.content) {
      if (block.type === "text" && capture?.assistant === true) textParts.push(block.text);
      else if (block.type === "thinking" && capture?.thinking === true)
        thinkingParts.push(block.thinking);
    }
    const text = textParts.join("\n");
    const thinking = thinkingParts.join("\n");
    if (text.trim() === "" && thinking.trim() === "") return;
    await recordCapture(ctx, active, {
      kind: "assistant",
      ...(text.trim() !== "" ? { text } : {}),
      ...(thinking.trim() !== "" ? { thinking } : {}),
    });
  });
  pi.on("tool_execution_start", async (event) => {
    if (event.toolName.startsWith("dual_mem_")) return;
    const path = captureToolPath(event.args);
    if (toolStarts.size >= TOOL_STARTS_LIMIT) {
      const oldest = toolStarts.keys().next().value;
      if (oldest !== undefined) toolStarts.delete(oldest);
    }
    toolStarts.set(event.toolCallId, {
      toolName: event.toolName,
      ...(path === undefined ? {} : { path }),
    });
  });
  pi.on("tool_execution_end", async (event, ctx) => {
    const started = toolStarts.get(event.toolCallId);
    toolStarts.delete(event.toolCallId);
    const toolName = started?.toolName ?? event.toolName;
    if (toolName.startsWith("dual_mem_")) return;
    const active = ensureConfig();
    if (event.isError === true) {
      debugLogger.log("tools", "tool_error", {
        tool: toolName,
        outcome: "failed",
        hasPath: started?.path !== undefined,
      });
    }
    const switches = active.capture?.toolCalls;
    if (switches?.enabled !== true) return;
    const failed = event.isError === true;
    if (failed ? switches.failures !== true : switches.paths !== true) return;
    // A path is written only under paths=true: successful records always have
    // one, failed records only when the call supplied one.
    const path = switches.paths === true ? started?.path : undefined;
    if (!failed && path === undefined) return;
    const error = failed ? captureToolError(event.result) : undefined;
    await recordCapture(ctx, active, {
      kind: "tool",
      tool: {
        name: toolName,
        outcome: failed ? "failed" : "ok",
        ...(path === undefined ? {} : { path }),
        ...(error === undefined ? {} : { error }),
      },
    });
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
    if (coordinator?.isLeader() === true) sessionEndScheduler.noteSettled(ctx);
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
  pi.registerTool(createListDomainsTool({ layout: domainLayout, ensureConfig }));
  pi.registerTool(createListMemoriesTool({ domainStores, ensureConfig, usage, provenance }));
  pi.registerTool(createListPendingTool({ ensureConfig }));
  const startManualDream = async (
    ctx: ExtensionContext,
    runOptions: { readonly previousError?: string; readonly request?: string } = {},
  ): Promise<void> => {
    const active = ensureConfig();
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
    const model = active.dream?.model ?? null;
    if (model === null) {
      ctx.ui.notify(
        `[pi-dual-mem] Dream is disabled. Set "dream.model": {"provider":"...","id":"..."} in ${userConfigPath(agentDir)} to enable it.`,
        "info",
      );
      return;
    }
    const activeCoordinator = await ensureCoordinator(ctx, captureProject.projectKey);
    if (!activeCoordinator.isLeader()) await activeCoordinator.start();
    const domainSnapshot = resolveActiveDomains(active, sessionDomains);
    const sessionId = ctx.sessionManager.getSessionId();
    const previousError = runOptions.previousError;
    const request = runOptions.request;
    if (!activeCoordinator.isLeader()) {
      const queued = await manualRequestStore
        .enqueue({
          projectKey: captureProject.projectKey,
          sessionId,
          domains: domainSnapshot,
          ...(previousError === undefined ? {} : { previousError }),
          ...(request === undefined ? {} : { request }),
        })
        .catch(() => false);
      const state = await projectStateStore.load(captureProject.projectKey).catch(() => undefined);
      const activeState = state?.active;
      const ttl = options.coordinatorTtlMs ?? DREAM_COORDINATOR_TTL_MS;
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
    if (dreamRunning) {
      const queued = await manualRequestStore
        .enqueue({
          projectKey: captureProject.projectKey,
          sessionId,
          domains: domainSnapshot,
          ...(previousError === undefined ? {} : { previousError }),
          ...(request === undefined ? {} : { request }),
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
    await manualRequestStore.take(captureProject.projectKey).catch(() => undefined);
    const started = startDreamLocked(ctx, {
      projectKey: captureProject.projectKey,
      projectRoot: captureProject.root,
      config: active,
      sessionDomains: domainSnapshot,
      ...(previousError === undefined ? {} : { previousError }),
      ...(request === undefined ? {} : { request }),
    });
    if (!started.started) {
      const queued = await manualRequestStore
        .enqueue({
          projectKey: captureProject.projectKey,
          sessionId,
          domains: domainSnapshot,
          ...(previousError === undefined ? {} : { previousError }),
          ...(request === undefined ? {} : { request }),
        })
        .catch(() => false);
      ctx.ui.notify(
        `[pi-dual-mem] ${started.result.error ?? "Dream could not start."}${
          queued ? " Manual request queued." : ""
        }`,
        "info",
      );
      return;
    }
    ctx.ui.notify(`[pi-dual-mem] Dream started using ${model.provider}/${model.id}.`, "info");
    trackBackground(
      started.promise
        .then((result) => {
          if (!result.ok && result.cancelled !== true && result.overlap !== true) {
            ctx.ui.notify(
              `[pi-dual-mem] Dream failed: ${result.error ?? "unknown error"}`,
              "warning",
            );
          }
        })
        .finally(() => {
          if (coordinator?.isLeader() === true) void processPendingTriggers(ctx);
        }),
    );
  };

  registerMemoryCommand(pi, {
    domainStores,
    usage,
    provenance,
    quarantine,
    snapshots,
    changeLog,
    pendingWrites,
    bundleStore,
    reviewStore,
    provisionalStore,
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
    reconcilePending: async (ctx) => {
      await reconcilePending(ctx);
    },
    onChanged: refreshStatus,
    ensureConfig,
    userConfigPath: userConfigPath(agentDir),
    captureStatus: readCaptureStatus,
    onSessionDomainsChanged: async (domains, _ctx) => {
      ensureConfig();
      sessionDomains = domains;
      applyConfig(config);
    },
    dream: async (ctx, runOptions) => {
      await startManualDream(ctx, runOptions);
    },
    dreamSay: async (ctx, text) => {
      const active = ensureConfig();
      const captureProject = await resolveCaptureProject(ctx.cwd, {
        projectKey: active.projectKey,
        aliases: active.projectAliases,
      }).catch(() => undefined);
      if (captureProject === undefined) return undefined;
      if (liveDreamSteer === undefined || liveDreamSteer.projectKey !== captureProject.projectKey)
        return undefined;
      try {
        await liveDreamSteer.steer(text);
        return "steered";
      } catch (error) {
        if (error instanceof Error && error.name === "ConversationIdle") return "idle";
        throw error;
      }
    },
    dreamRetry: async (ctx) => {
      const active = ensureConfig();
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
      const loadJournal = options.loadDreamJournal ?? loadDurableDreamJournal;
      const journal = await loadJournal(active.dataDir, captureProject.projectKey).catch(
        () => undefined,
      );
      const lastRun = journal?.lastRun;
      if (
        lastRun === undefined ||
        (lastRun.outcome !== "failed" && lastRun.outcome !== "skipped")
      ) {
        ctx.ui.notify(
          "[pi-dual-mem] No failed dream to retry for this project; use /dual-mem dream-run.",
          "info",
        );
        return;
      }
      await startManualDream(ctx, {
        previousError: lastRun.error ?? "previous dream failed",
      });
    },
    dreamReset: async (ctx) => {
      const active = ensureConfig();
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
      if (dreamRunning) {
        ctx.ui.notify(
          "[pi-dual-mem] A dream run is active for this project; wait for it to finish before /dual-mem dream-reset.",
          "warning",
        );
        return;
      }
      const model = active.dream?.model ?? null;
      if (model === null) {
        ctx.ui.notify(
          `[pi-dual-mem] Dream is disabled. Set "dream.model": {"provider":"...","id":"..."} in ${userConfigPath(agentDir)} to enable it.`,
          "info",
        );
        return;
      }
      const activeCoordinator = await ensureCoordinator(ctx, captureProject.projectKey);
      if (!activeCoordinator.isLeader()) await activeCoordinator.start();
      const state = await projectStateStore.load(captureProject.projectKey).catch(() => undefined);
      const activeState = state?.active;
      const ttl = options.coordinatorTtlMs ?? DREAM_COORDINATOR_TTL_MS;
      const fresh =
        activeState !== undefined &&
        activeState.sessionId !== ctx.sessionManager.getSessionId() &&
        Date.parse(activeState.heartbeatAt) + ttl >= currentDate().getTime();
      if (!activeCoordinator.isLeader() || fresh) {
        ctx.ui.notify(
          `[pi-dual-mem] Dream is active or coordinated by another session${
            fresh ? ` (${activeState.sessionId})` : ""
          }; /dual-mem dream-reset is refused while a dream run may be in flight.`,
          "warning",
        );
        return;
      }
      let runtime: DreamRunRuntime | undefined;
      try {
        runtime = await openDreamRuntime(ctx, {
          config: active,
          projectKey: captureProject.projectKey,
          model,
        });
        if (runtime.resetConversation === undefined) {
          ctx.ui.notify(
            "[pi-dual-mem] Dream runtime does not support conversation reset.",
            "warning",
          );
          return;
        }
        const hadConversation = await runtime.resetConversation();
        ctx.ui.notify(
          hadConversation
            ? "[pi-dual-mem] Dream conversation reset for this project. The next dream run starts in a clean conversation."
            : "[pi-dual-mem] No dream conversation exists for this project yet; nothing to reset.",
          "info",
        );
      } catch (error) {
        ctx.ui.notify(
          `[pi-dual-mem] Dream reset failed: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
      } finally {
        if (runtime?.close !== undefined) await runtime.close().catch(() => undefined);
      }
    },
    isDreamRunning: () => dreamRunning,
    now: currentDate,
    dreamStateTtlMs: options.coordinatorTtlMs ?? DREAM_PROJECT_STATE_TTL_MS,
  });
}

interface CaptureCounts {
  readonly active: number;
  readonly outsideWindow: number;
  readonly refused: number;
}

interface StatusLines {
  readonly folded: FoldedStatus;
  readonly expanded: ExpandedStatus;
}

function configSnapshot(config: DualMemConfig): Record<string, unknown> {
  return {
    dataDir: config.dataDir,
    limits: {
      indexCharLimit: config.indexCharLimit,
      injectionCharLimit: config.injectionCharLimit,
      entryBodyCharLimit: config.entryBodyCharLimit,
      descriptionCharLimit: config.descriptionCharLimit,
    },
    writePolicy: config.writePolicy,
    debug: { enabled: config.debug.enabled, path: config.debug.path },
    domains: {
      active: config.activeDomains,
      defaults: config.defaultDomains,
      defined: Object.keys(config.domainDefinitions).sort(),
      detected: config.detectedDomains.map((domain) => domain.name),
    },
    warnings: config.warnings.length,
  };
}

async function buildStatus(
  domainStores: DomainStores,
  ctx: ExtensionContext,
  indexLimit: number,
  pendingSummary: PendingSummary,
  capture?: CaptureCounts,
): Promise<StatusLines> {
  try {
    const libraries = await domainStores.resolveAll(ctx);
    const states = await Promise.all(libraries.map(async (library) => library.store.read()));
    const usageByLocation = new Map(
      libraries.map((library, index) => [library.location, states[index]?.indexUsage ?? 0]),
    );
    const profile = indexCapacity(usageByLocation.get("profile") ?? 0, indexLimit).percent;
    const global = indexCapacity(usageByLocation.get("global") ?? 0, indexLimit).percent;
    const self = indexCapacity(usageByLocation.get("self") ?? 0, indexLimit).percent;
    const sharedLocations = [...usageByLocation.keys()].filter(
      (location) => location !== "profile" && location !== "global" && location !== "self",
    );
    const shared = sharedLocations.map((location) => usageByLocation.get(location) ?? 0);
    const parts = [styleUsage("P", profile), styleUsage("mem G", global), styleUsage("S", self)];
    if (shared.length > 0) {
      const usageSum = shared.reduce((sum, value) => sum + value, 0);
      parts.push(styleUsage("D", indexCapacity(usageSum, indexLimit * shared.length).percent));
    }
    const dot = `\x1b[${MUTED_COLOR}m·\x1b[0m`;
    const domainCount = libraries.filter(
      (library) => library.location !== "profile" && library.location !== "global",
    ).length;
    const usage = parts.join(` ${dot} `);
    const domainCountStyled = styleCount("domains", domainCount);
    const domainsLabel = `\x1b[${MUTED_COLOR}mdomains\x1b[0m`;
    const badges = renderDomainBadges(libraries.map((library) => library.location));
    const actions: string[] = [];
    actions.push(`\x1b[${MUTED_COLOR}m${formatPendingSummary(pendingSummary)}\x1b[0m`);
    const captureDetail = formatCaptureDetail(capture);
    const expanded: ExpandedStatus = {
      usage,
      ...(actions.length === 0 ? {} : { actions }),
      domainsLabel,
      domains: badges,
      domainsCompact: domainCountStyled,
    };
    const folded: FoldedStatus = {
      usage,
      domains: domainCountStyled,
      ...(pendingSummary.total === 0
        ? {}
        : { pending: stylePending("pending", pendingSummary.total) }),
      ...(captureDetail === undefined ? {} : { capture: captureDetail }),
    };
    return { folded, expanded };
  } catch {
    return {
      folded: { usage: "memory unavailable" },
      expanded: {
        usage: "memory unavailable",
        domainsLabel: "",
        domains: [],
        domainsCompact: "",
      },
    };
  }
}

function formatCaptureDetail(capture: CaptureCounts | undefined): string | undefined {
  if (capture === undefined) return undefined;
  const fields: string[] = [];
  if (capture.active > 0) fields.push(`${capture.active} active`);
  if (capture.outsideWindow > 0) fields.push(`${capture.outsideWindow} outside`);
  return fields.length === 0
    ? undefined
    : `\x1b[${MUTED_COLOR}mcapture ${fields.join(" · ")}\x1b[0m`;
}

/** Muted label with a usage percentage colored green, amber or red at 70% and 90%. */
function styleUsage(label: string, percent: number): string {
  const color =
    percent >= 90 ? "38;2;224;108;108" : percent >= 70 ? "38;2;222;141;90" : "38;2;104;183;141";
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[${color}m${percent}%\x1b[0m`;
}

/** Muted label with a green entry count. */
function styleCount(label: string, count: number): string {
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[38;2;104;183;141m${count}\x1b[0m`;
}

/** Muted label with an amber count for pending candidates awaiting review. */
function stylePending(label: string, count: number): string {
  return `\x1b[${MUTED_COLOR}m${label}\x1b[0m \x1b[38;2;222;141;90m${count}\x1b[0m`;
}

const DOMAIN_BADGE_COLORS = [
  "38;2;167;152;215",
  "38;2;105;173;208",
  "38;2;222;141;90",
  "38;2;93;179;186",
];

/** Colored badges naming the profile library, this session's self and active shared domains. */
function renderDomainBadges(locations: readonly string[]): string[] {
  const badges = ["\x1b[38;2;167;152;215m● profile\x1b[0m", "\x1b[38;2;104;183;141m● self\x1b[0m"];
  const shared = locations.filter(
    (location) => location !== "profile" && location !== "global" && location !== "self",
  );
  shared.forEach((name, index) => {
    const color = DOMAIN_BADGE_COLORS[index % DOMAIN_BADGE_COLORS.length] ?? "38;2;167;152;215";
    badges.push(`\x1b[${color}m● ${name}\x1b[0m`);
  });
  return badges;
}
