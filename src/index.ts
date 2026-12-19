/**
 * pi-dual-mem: a global memory store shared across projects and a project
 * memory store isolated to the current repository. This entry registers the
 * prompt sections, the snapshot lifecycle, the memory tools and `/dual-mem`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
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
  createPiDreamProvider,
  type DreamProgress,
  type DreamProvider,
  executeProvisionalCandidate,
  LocalDreamCheckpointStore,
  LocalDreamExecutor,
  runDream,
} from "./dream.js";
import {
  createDurableDreamModels,
  createDurableDreamSeams,
  type DreamRuntimeSeams,
  openDurableDreamRuntime,
} from "./dream-durable.js";
import {
  analyzeDreamInputs,
  NightlyDreamScheduler,
  NightlyScheduleStore,
} from "./dream-nightly.js";
import {
  computeSessionEndActivityKey,
  SessionEndDreamScheduler,
  SessionEndDreamStateStore,
} from "./dream-session-end.js";
import type { EntryRecord } from "./entry-file.js";
import { memorySections, renderSectionsForPrompt, sectionsMissingFrom } from "./injection.js";
import { applyInjectionBudgetWithKept, collectSections } from "./injection-budget.js";
import { findLegacyMemoryTools, legacyMemoryWarning } from "./legacy-memory.js";
import {
  formatPendingSummary,
  type PendingWrite,
  PendingWriteStaleError,
  PendingWrites,
} from "./pending.js";
import { encodeProjectKey } from "./project-key.js";
import { ProvenanceStore } from "./provenance.js";
import { ProvisionalStore } from "./provisional-store.js";
import { QuarantineStore } from "./quarantine.js";
import { readSessionDomains, resolveActiveDomains } from "./session-domains.js";
import { SnapshotService } from "./snapshot.js";
import { createCreateDomainTool } from "./tools/create-domain.js";
import { createDeleteTool } from "./tools/delete.js";
import { createListDomainsTool } from "./tools/list-domains.js";
import { createListMemoriesTool } from "./tools/list-memories.js";
import { createMoveTool } from "./tools/move.js";
import { createReadTool } from "./tools/read.js";
import { createUpsertTool } from "./tools/upsert.js";
import { PanelWidget } from "./ui/panel-widget.js";
import { type ExpandedStatus, type FoldedStatus, MUTED_COLOR } from "./ui/status-widget.js";
import { type UsageEntryTarget, UsageStore } from "./usage.js";

const STATUS_WIDGET_KEY = "pi-dual-mem-status";

export interface ExtensionOptions {
  /** pi agent directory holding `pi-dual-mem.json`; defaults to pi's own agent dir. */
  readonly agentDir?: string;
  /** Project root read for `.pi/pi-dual-mem.json`; defaults to the process cwd. */
  readonly cwd?: string;
  /** Override the dream model provider factory for tests. */
  readonly createDreamProvider?: (ctx: ExtensionContext, config: DreamModelConfig) => DreamProvider;
  /** Override the durable dream runtime opener for tests. */
  readonly openDreamRuntime?: typeof openDurableDreamRuntime;
  /** Override the wall clock for nightly scheduler tests. */
  readonly now?: () => Date;
  /** Override the nightly scheduler poll interval for tests. */
  readonly nightlyPollMs?: number;
  /** Override the session-end dream debounce for tests. */
  readonly sessionEndDebounceMs?: number;
  /** Override the session-end dream minimum interval for tests. */
  readonly sessionEndMinIntervalMs?: number;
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
  const checkpointStore = new LocalDreamCheckpointStore(config.dataDir);
  const nightlyStore = new NightlyScheduleStore(config.dataDir);
  const sessionEndStore = new SessionEndDreamStateStore(config.dataDir);
  let nightlyContext: ExtensionContext | undefined;
  const pendingWrites = new PendingWrites();
  let dreamRunning = false;
  let activeDreamAbort: AbortController | undefined;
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
    bodyLimit: config.entryBodyCharLimit,
    descriptionLimit: config.descriptionCharLimit,
    indexLimit: config.indexCharLimit,
  });

  let configSignature = "";
  const applyConfig = (next: DualMemConfig): void => {
    config = next;
    configLoaded = true;
    configSignature = JSON.stringify(next);
    changeLog.configure(next.dataDir);
    usage.configure(next.dataDir);
    provenance.configure(next.dataDir);
    quarantine.configure(next.dataDir);
    captureStore.configure(next.dataDir);
    provisionalStore.configure(next.dataDir);
    checkpointStore.configure(next.dataDir);
    nightlyStore.configure(next.dataDir);
    sessionEndStore.configure(next.dataDir);
    debugLogger.configure({ enabled: next.debug.enabled, path: next.debug.path });
    debugLogger.log("config", "resolved", configSnapshot(next));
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
      bodyLimit: next.entryBodyCharLimit,
      descriptionLimit: next.descriptionCharLimit,
      indexLimit: next.indexCharLimit,
    });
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
      pending: provisional.pending,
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
      add(budgeted.kept[0], sections.globalPath);
      add(budgeted.kept[1], sections.selfPath);
      for (const [offset, domain] of sections.shared.entries())
        add(budgeted.kept[offset + 2], domain.path);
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
  const renderPanel = (ctx: ExtensionContext): void => {
    const status = currentStatus ?? fallbackStatus;
    const progress = currentProgress;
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
      pending: progress.pending,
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
  const refreshStatus = async (ctx: ExtensionContext): Promise<void> => {
    const activeConfig = ensureConfig();
    const capture = await readCaptureStatus(ctx).catch(() => undefined);
    const pending = pendingWrites.list();
    const status = await buildStatus(
      domainStores,
      ctx,
      activeConfig.indexCharLimit,
      pending,
      capture,
    );
    currentStatus = status;
    renderPanel(ctx);
    await debugLog("session", "status", ctx, { pending: pending.length, capture });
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
    return { activityKey: computeSessionEndActivityKey({ captureIds }) };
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
  const createDreamRuntimeSeams = (
    ctx: ExtensionContext,
    input: {
      readonly config: DualMemConfig;
      readonly projectKey: string;
      readonly model: DreamModelConfig;
      readonly provider: DreamProvider;
      readonly contextWindow?: number;
    },
  ): DreamRuntimeSeams | undefined => {
    if (input.config.dream?.durable.enabled !== true) return undefined;
    const fallbackExecutor = new LocalDreamExecutor({
      provider: input.provider,
      ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
      descriptionLimit: input.config.descriptionCharLimit,
      bodyLimit: input.config.entryBodyCharLimit,
    });
    return createDurableDreamSeams({
      open: () =>
        (options.openDreamRuntime ?? openDurableDreamRuntime)({
          directory: join(
            input.config.dataDir,
            "dream-durable",
            encodeProjectKey(input.projectKey),
          ),
          projectKey: input.projectKey,
          model: input.model,
          models: createDurableDreamModels(ctx.modelRegistry),
          ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
          descriptionLimit: input.config.descriptionCharLimit,
          bodyLimit: input.config.entryBodyCharLimit,
        }),
      fallbackExecutor,
      fallbackCheckpointStore: checkpointStore,
      onFallback: (message) =>
        ctx.ui.notify(
          `[pi-dual-mem] Durable dream runtime unavailable (${message}); falling back to the in-process executor.`,
          "warning",
        ),
    });
  };
  const closeDreamRuntimeSeams = async (
    ctx: ExtensionContext,
    seams: DreamRuntimeSeams | undefined,
  ): Promise<void> => {
    if (seams === undefined) return;
    try {
      await seams.close();
    } catch (error) {
      ctx.ui.notify(
        `[pi-dual-mem] Durable dream runtime close failed: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
    }
  };
  const runScheduledDream = async (
    ctx: ExtensionContext,
    input: {
      readonly projectKey: string;
      readonly projectRoot: string;
      readonly config: DualMemConfig;
      readonly previousError?: string;
      readonly extraNotes?: readonly string[];
      readonly onProgress?: (progress: DreamProgress) => void;
      readonly signal?: AbortSignal;
    },
  ): Promise<Awaited<ReturnType<typeof runDream>>> => {
    const model = input.config.dream?.model ?? null;
    if (model === null) throw new Error("scheduled dream requires dream.model");
    const provider = (options.createDreamProvider ?? createPiDreamProvider)(ctx, model);
    const seams = createDreamRuntimeSeams(ctx, {
      config: input.config,
      projectKey: input.projectKey,
      model,
      provider,
    });
    const notices: Array<{ message: string; type: "info" | "warning" }> = [];
    try {
      const report = await runDream({
        ctx,
        config: input.config,
        sessionDomains,
        projectKey: input.projectKey,
        projectRoot: input.projectRoot,
        domainStores,
        captureStore,
        provisionalStore,
        checkpointStore: seams?.checkpointStore ?? checkpointStore,
        ...(seams === undefined ? {} : { executor: seams.executor }),
        pendingWrites,
        changeLog,
        provenance,
        quarantine,
        usage,
        provider,
        modelLabel: `${model.provider}/${model.id}`,
        ...(input.previousError === undefined ? {} : { previousError: input.previousError }),
        ...(input.extraNotes === undefined ? {} : { extraNotes: input.extraNotes }),
        onChanged: refreshStatus,
        onNotice: (message, type) => notices.push({ message, type }),
        ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
        ...(seams?.progressRecord === undefined ? {} : { progressRecord: seams.progressRecord }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      return report;
    } finally {
      await closeDreamRuntimeSeams(ctx, seams);
      for (const notice of notices) ctx.ui.notify(notice.message, notice.type);
    }
  };
  const runLockedDream = async (
    ctx: ExtensionContext,
    input: {
      readonly projectKey: string;
      readonly projectRoot: string;
      readonly config: DualMemConfig;
      readonly previousError?: string;
      readonly extraNotes?: readonly string[];
      readonly onProgress?: (progress: DreamProgress) => void;
    },
  ): Promise<{
    ok: boolean;
    reportPath?: string;
    error?: string;
    overlap?: boolean;
    cancelled?: boolean;
  }> => {
    if (dreamRunning) {
      return { ok: false, overlap: true, error: "Dream is already running for this project." };
    }
    dreamRunning = true;
    const controller = new AbortController();
    activeDreamAbort = controller;
    await refreshStatus(ctx).catch(() => undefined);
    try {
      const report = await runScheduledDream(ctx, {
        ...input,
        signal: controller.signal,
        onProgress: (progress) => showDreamProgress(ctx, progress),
      });
      const overlap =
        report.ok === false &&
        report.error !== undefined &&
        (report.error.includes("already running") ||
          report.error.includes("Cannot acquire dream lock"));
      return {
        ok: report.ok,
        ...(report.cancelled === true ? { cancelled: true } : {}),
        ...(report.reportPath === undefined ? {} : { reportPath: report.reportPath }),
        ...(report.error === undefined ? {} : { error: report.error }),
        ...(overlap ? { overlap: true } : {}),
      };
    } catch (error) {
      const aborted =
        controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
      const message = aborted
        ? "Dream cancelled."
        : error instanceof Error
          ? error.message
          : String(error);
      const model = input.config.dream?.model;
      showDreamProgress(ctx, {
        outcome: aborted ? "skipped" : "failed",
        error: message,
        ...(model === undefined || model === null
          ? {}
          : { model: `${model.provider}/${model.id}` }),
        project: input.projectKey,
      });
      return { ok: false, ...(aborted ? { cancelled: true } : {}), error: message };
    } finally {
      clearDreamProgress(ctx);
      if (activeDreamAbort === controller) activeDreamAbort = undefined;
      dreamRunning = false;
      await refreshStatus(ctx).catch(() => undefined);
    }
  };

  const nightlyScheduler = new NightlyDreamScheduler({
    store: nightlyStore,
    getConfig: () => ensureConfig(),
    getContext: () => nightlyContext,
    getProject: resolveCurrentProject,
    analyze: readNightlyStats,
    isBusy: () => dreamRunning,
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
    run: (ctx, input) => runLockedDream(ctx, input),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.sessionEndDebounceMs === undefined
      ? {}
      : { debounceMs: options.sessionEndDebounceMs }),
    ...(options.sessionEndMinIntervalMs === undefined
      ? {}
      : { minIntervalMs: options.sessionEndMinIntervalMs }),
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
    domainLayout.clear();
    domainStores.clear();
    captureWarningShown = false;
    clearToolStarts();
    sessionEndScheduler.stop();
    const captureProject = await resolveCaptureProject(ctx.cwd, {
      projectKey: activeConfig.projectKey,
      aliases: activeConfig.projectAliases,
    }).catch(() => undefined);
    if (captureProject !== undefined) {
      const persisted = await provisionalStore
        .listActive(captureProject.projectKey)
        .catch(() => []);
      for (const candidate of persisted) {
        if (candidate.status !== "pending" || pendingWrites.has(candidate.id)) continue;
        const locationLabel =
          candidate.scope === "global" ? "global" : (candidate.domain ?? "self");
        const description =
          candidate.action === "upsert"
            ? `dream upsert ${locationLabel} (${candidate.category ?? "other"}): ${candidate.name}`
            : `dream delete ${locationLabel}: ${candidate.name}`;
        pendingWrites.add({
          id: candidate.id,
          scope: candidate.scope,
          operation: candidate.action,
          description,
          createdAt: candidate.createdAt,
          source: "dream",
          ...(candidate.reason !== undefined ? { evidence: candidate.reason } : {}),
          provenance: "model",
          proposalOnly: true,
          execute: () =>
            executeProvisionalCandidate(
              candidate.projectKey,
              candidate.id,
              {
                ctx,
                config: ensureConfig(),
                domainStores,
                changeLog,
                provenance,
                usage,
                onChanged: refreshStatus,
              },
              provisionalStore,
            ),
          onReject: async () => {
            const refused = await provisionalStore.markRefused(candidate.projectKey, candidate.id);
            if (refused === undefined) throw new PendingWriteStaleError(candidate.id);
            await refreshStatus(ctx).catch(() => undefined);
          },
        });
      }
    }
    await refreshStatus(ctx).catch(() => {});
    nightlyContext = ctx;
    nightlyScheduler.start(ctx);
    await sessionEndScheduler.prepare(ctx).catch(() => undefined);
    await debugLog("session", "session_start", ctx, {
      pending: pendingWrites.list().length,
      capture: await readCaptureStatus(ctx).catch(() => undefined),
    });
  });
  pi.on("session_shutdown", async () => {
    activeDreamAbort?.abort();
    activeDreamAbort = undefined;
    sessionEndScheduler.stop();
    nightlyScheduler.stop();
    nightlyContext = undefined;
  });
  pi.on("before_agent_start", async (event, ctx) => {
    ensureConfig();
    sessionEndScheduler.cancel();
    await sessionEndScheduler.prepare(ctx).catch(() => undefined);
    const snapshot = await snapshots.ensure(ctx);
    const sections = memorySections(snapshot);
    if (debugLogger.isEnabled()) {
      debugLogger.log("inject", "before_agent_start", {
        budget: snapshot.budget,
        snapshot: { globalChars: snapshot.global.length, domainsChars: snapshot.domains.length },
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
    captureWarningShown = false;
    clearToolStarts();
    sessionEndScheduler.cancel();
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
    ensureConfig();
    sessionEndScheduler.noteSettled(ctx);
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
  registerMemoryCommand(pi, {
    domainStores,
    usage,
    provenance,
    quarantine,
    snapshots,
    changeLog,
    pendingWrites,
    onChanged: refreshStatus,
    ensureConfig,
    userConfigPath: userConfigPath(agentDir),
    captureStatus: readCaptureStatus,
    onSessionDomainsChanged: async (domains, _ctx) => {
      ensureConfig();
      sessionDomains = domains;
      applyConfig(config);
    },
    dream: async (ctx) => {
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
      if (dreamRunning) {
        ctx.ui.notify("[pi-dual-mem] Dream is already running.", "info");
        return;
      }
      dreamRunning = true;
      const controller = new AbortController();
      activeDreamAbort = controller;
      showDreamProgress(ctx, {
        outcome: "running",
        stage: "scanning",
        model: `${model.provider}/${model.id}`,
        project: captureProject.projectKey,
      });
      await refreshStatus(ctx).catch(() => {});
      ctx.ui.notify(`[pi-dual-mem] Dream started using ${model.provider}/${model.id}.`, "info");
      void (async () => {
        const notices: Array<{ message: string; type: "info" | "warning" }> = [];
        try {
          const provider = (options.createDreamProvider ?? createPiDreamProvider)(ctx, model);
          const contextWindow = ctx.modelRegistry?.find?.(model.provider, model.id)?.contextWindow;
          const seams = createDreamRuntimeSeams(ctx, {
            config: active,
            projectKey: captureProject.projectKey,
            model,
            provider,
            ...(contextWindow === undefined ? {} : { contextWindow }),
          });
          try {
            await runDream({
              ctx,
              projectKey: captureProject.projectKey,
              projectRoot: captureProject.root,
              captureStore,
              provisionalStore,
              checkpointStore: seams?.checkpointStore ?? checkpointStore,
              ...(seams === undefined ? {} : { executor: seams.executor }),
              ...(contextWindow === undefined ? {} : { contextWindow }),
              config: active,
              sessionDomains,
              domainStores,
              pendingWrites,
              changeLog,
              provenance,
              quarantine,
              usage,
              provider,
              modelLabel: `${model.provider}/${model.id}`,
              onChanged: refreshStatus,
              onNotice: (message, type) => notices.push({ message, type }),
              onProgress: (progress) => showDreamProgress(ctx, progress),
              ...(seams?.progressRecord === undefined
                ? {}
                : { progressRecord: seams.progressRecord }),
              signal: controller.signal,
            });
            await refreshStatus(ctx).catch(() => {});
          } finally {
            await closeDreamRuntimeSeams(ctx, seams);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          showDreamProgress(ctx, {
            outcome: "failed",
            error: message,
            model: `${model.provider}/${model.id}`,
            project: captureProject.projectKey,
          });
          notices.push({
            message: `[pi-dual-mem] Dream failed: ${message}`,
            type: "warning",
          });
        } finally {
          clearDreamProgress(ctx);
          if (activeDreamAbort === controller) activeDreamAbort = undefined;
          dreamRunning = false;
          await refreshStatus(ctx).catch(() => {});
          for (const notice of notices) ctx.ui.notify(notice.message, notice.type);
        }
      })();
    },
    isDreamRunning: () => dreamRunning,
  });
}

interface CaptureCounts {
  readonly active: number;
  readonly outsideWindow: number;
  readonly pending: number;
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
  pending: readonly PendingWrite[] = [],
  capture?: CaptureCounts,
): Promise<StatusLines> {
  try {
    const libraries = await domainStores.resolveAll(ctx);
    const states = await Promise.all(libraries.map(async (library) => library.store.read()));
    const usageByLocation = new Map(
      libraries.map((library, index) => [library.location, states[index]?.indexUsage ?? 0]),
    );
    const global = indexCapacity(usageByLocation.get("global") ?? 0, indexLimit).percent;
    const self = indexCapacity(usageByLocation.get("self") ?? 0, indexLimit).percent;
    const sharedLocations = [...usageByLocation.keys()].filter(
      (location) => location !== "global" && location !== "self",
    );
    const shared = sharedLocations.map((location) => usageByLocation.get(location) ?? 0);
    const parts = [styleUsage("mem G", global), styleUsage("S", self)];
    if (shared.length > 0) {
      const usageSum = shared.reduce((sum, value) => sum + value, 0);
      parts.push(styleUsage("D", indexCapacity(usageSum, indexLimit * shared.length).percent));
    }
    const dot = `\x1b[${MUTED_COLOR}m·\x1b[0m`;
    const domainCount = libraries.filter((library) => library.location !== "global").length;
    const usage = parts.join(` ${dot} `);
    const domainCountStyled = styleCount("domains", domainCount);
    const domainsLabel = `\x1b[${MUTED_COLOR}mdomains\x1b[0m`;
    const badges = renderDomainBadges(libraries.map((library) => library.location));
    const actions: string[] = [];
    if (pending.length > 0) {
      actions.push(`\x1b[${MUTED_COLOR}m${formatPendingSummary(pending)}\x1b[0m`);
      const sharedCount = pending.filter((item) => item.source === "dream").length;
      actions.push(`\x1b[${MUTED_COLOR}mshared ${sharedCount}\x1b[0m`);
      actions.push(`\x1b[${MUTED_COLOR}mlocal ${pending.length - sharedCount}\x1b[0m`);
    }
    if (capture !== undefined && capture.refused > 0) {
      actions.push(`\x1b[${MUTED_COLOR}mrefused ${capture.refused}\x1b[0m`);
    }
    const captureDetail = formatCaptureDetail(capture);
    const expanded: ExpandedStatus = {
      usage,
      ...(actions.length === 0 ? {} : { actions }),
      domainsLabel,
      domains: badges,
      domainsCompact: domainCountStyled,
      ...(captureDetail === undefined ? {} : { capture: captureDetail }),
    };
    const folded: FoldedStatus = {
      usage,
      domains: domainCountStyled,
      ...(pending.length === 0 ? {} : { pending: stylePending("pending", pending.length) }),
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

/** Colored badges naming this session's self and active shared domains. */
function renderDomainBadges(locations: readonly string[]): string[] {
  const badges = ["\x1b[38;2;104;183;141m● self\x1b[0m"];
  const shared = locations.filter((location) => location !== "global" && location !== "self");
  shared.forEach((name, index) => {
    const color = DOMAIN_BADGE_COLORS[index % DOMAIN_BADGE_COLORS.length] ?? "38;2;167;152;215";
    badges.push(`\x1b[${color}m● ${name}\x1b[0m`);
  });
  return badges;
}
