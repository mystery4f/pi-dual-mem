import { stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { BundleStore } from "./bundle-store.js";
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
  type DualMemConfig,
  legacySettingsWarning,
  loadConfig,
  userConfigPath,
} from "./config.js";
import { runHeuristicCuration } from "./curate.js";
import { type DebugModule, debugLogger } from "./debug.js";
import { DomainLayout } from "./domain-store.js";
import { DomainStores } from "./domain-stores.js";
import type { DreamJournalEntry, DreamProgress, DreamRunRuntime } from "./dream.js";
import { DreamProjectActivityStore, DreamRerunRequestStore } from "./dream-activity.js";
import { DREAM_COORDINATOR_TTL_MS, DreamCoordinatorStore } from "./dream-coordinator.js";
import type { openDurableDreamRuntime } from "./dream-durable.js";
import { analyzeDreamInputs, NightlyScheduleStore } from "./dream-nightly.js";
import { createDreamRuntime } from "./dream-runtime.js";
import { computeSessionEndActivityKey, SessionEndDreamStateStore } from "./dream-session-end.js";
import {
  DREAM_PROJECT_STATE_TTL_MS,
  DreamManualRequestStore,
  DreamProjectStateStore,
} from "./dream-state.js";
import { createDreamTriggers, createLeaderGate, type DreamTriggers } from "./dream-triggers.js";
import { loadDurableDreamJournal } from "./dream-view.js";
import { type EntryRecord, slugForName } from "./entry-file.js";
import { memorySections, renderSectionsForPrompt, sectionsMissingFrom } from "./injection.js";
import { applyInjectionBudgetWithKept, collectSections } from "./injection-budget.js";
import { findLegacyMemoryTools, legacyMemoryWarning } from "./legacy-memory.js";
import { PROFILE_DOCUMENT_NAME } from "./library-descriptions.js";
import { PendingWrites, pendingCounts, reconcileSharedPending } from "./pending.js";
import { createSharedPendingWrite } from "./pending-reconcile.js";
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
  const pendingWrites = new PendingWrites();
  const backgroundTasks = new Set<Promise<unknown>>();
  const trackBackground = (promise: Promise<unknown>): void => {
    const tracked = promise.catch(() => undefined);
    backgroundTasks.add(tracked);
    void tracked.then(() => {
      backgroundTasks.delete(tracked);
    });
  };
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
  let profileDocumentStamp: string | undefined;
  const snapshots = new SnapshotService(
    pi,
    async (ctx: ExtensionContext) => {
      const activeConfig = ensureConfig();
      const collected = await collectSections(domainLayout, domainStores, ctx, provenance);
      const profileDocumentPath =
        collected.profilePath === undefined
          ? undefined
          : relative(
              resolve(activeConfig.dataDir),
              join(resolve(collected.profilePath), `${slugForName(PROFILE_DOCUMENT_NAME)}.md`),
            )
              .split("\\")
              .join("/");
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
    isLeader: () => gate.holdsLease(),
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
    currentProgress = undefined;
    progressExpanded = false;
    renderPanel(ctx);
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
    sharedState.selectProject(captureProject.projectKey);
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
    await sharedState.load();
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
    provisionalStore,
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
    trackBackground,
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
    captureWarningShown = false;
    clearToolStarts();
    sharedState.reset();
    triggers.stopSchedulers();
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
    const leader = activeCoordinator === undefined ? false : await activeCoordinator.start();
    if (leader) await triggers.beginLeadership(ctx);
    else triggers.stopSchedulers();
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
    triggers.cancelSessionEnd();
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
  pi.registerTool(createListDomainsTool({ layout: domainLayout, ensureConfig }));
  pi.registerTool(createListMemoriesTool({ domainStores, ensureConfig, usage, provenance }));
  pi.registerTool(createListPendingTool({ ensureConfig }));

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
      await triggers.startManualDream(ctx, runOptions);
    },
    dreamSay: async (ctx, text) => {
      const active = ensureConfig();
      const captureProject = await resolveCaptureProject(ctx.cwd, {
        projectKey: active.projectKey,
        aliases: active.projectAliases,
      }).catch(() => undefined);
      if (captureProject === undefined) return undefined;
      return await runtime.steer(captureProject.projectKey, text);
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
      await triggers.startManualDream(ctx, {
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
      if (runtime.isRunning()) {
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
      const activeCoordinator = await triggers.ensureCoordinator(ctx, captureProject.projectKey);
      if (!gate.holdsLease()) await activeCoordinator.start();
      const state = await projectStateStore.load(captureProject.projectKey).catch(() => undefined);
      const activeState = state?.active;
      const ttl = options.coordinatorTtlMs ?? DREAM_COORDINATOR_TTL_MS;
      const fresh =
        activeState !== undefined &&
        activeState.sessionId !== ctx.sessionManager.getSessionId() &&
        Date.parse(activeState.heartbeatAt) + ttl >= currentDate().getTime();
      if (!gate.holdsLease() || fresh) {
        ctx.ui.notify(
          `[pi-dual-mem] Dream is active or coordinated by another session${
            fresh ? ` (${activeState.sessionId})` : ""
          }; /dual-mem dream-reset is refused while a dream run may be in flight.`,
          "warning",
        );
        return;
      }
      let openedRuntime: DreamRunRuntime | undefined;
      try {
        openedRuntime = await runtime.open(ctx, {
          config: active,
          projectKey: captureProject.projectKey,
          model,
        });
        if (openedRuntime === undefined || openedRuntime.resetConversation === undefined) {
          ctx.ui.notify(
            "[pi-dual-mem] Dream runtime does not support conversation reset.",
            "warning",
          );
          return;
        }
        const hadConversation = await openedRuntime.resetConversation();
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
        if (openedRuntime?.close !== undefined) await openedRuntime.close().catch(() => undefined);
      }
    },
    isDreamRunning: () => runtime.isRunning(),
    now: currentDate,
    dreamStateTtlMs: options.coordinatorTtlMs ?? DREAM_PROJECT_STATE_TTL_MS,
  });
}
