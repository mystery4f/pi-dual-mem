/**
 * Durable dream runtime: opening the runtime, running one scheduled dream,
 * and tracking the active run and live steering for this session.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CaptureStore } from "./capture-store.js";
import type { ChangeLog } from "./changes.js";
import { type DreamModelConfig, type DualMemConfig, userConfigPath } from "./config.js";
import type { DomainStores } from "./domain-stores.js";
import type { DreamToolState } from "./dream/tool-state.js";
import { createDurableDreamModels, openDurableDreamRuntime } from "./dream-durable.js";
import type { DreamRunMode } from "./dream-mode.js";
import { createBundleDreamProposalService } from "./dream-proposals.js";
import { type DreamProgress, type DreamRunRuntime, runDream } from "./dream-run.js";
import type { DreamProjectOutcome, DreamProjectStateStore } from "./dream-state.js";
import { createDreamToolExtension } from "./dream-tools.js";
import type { LeaderGate } from "./dream-triggers.js";
import type { PendingWrites } from "./pending.js";
import { encodeProjectKey } from "./project-key.js";
import type { ProvenanceStore } from "./provenance.js";
import type { QuarantineStore } from "./quarantine.js";
import type { ReviewStore } from "./review-store.js";
import { resolveActiveDomains } from "./session-domains.js";
import type { ActiveDreamRun, SharedDreamState } from "./shared-dream-state.js";
import type { UsageStore } from "./usage.js";

export interface DreamLockedResult {
  ok: boolean;
  reportPath?: string;
  fingerprint?: string;
  error?: string;
  skipReason?: string;
  overlap?: boolean;
  overlapReason?: "running" | "lease" | "lock";
  cancelled?: boolean;
}

export interface DreamLockedInput {
  readonly projectKey: string;
  readonly projectRoot: string;
  readonly config: DualMemConfig;
  readonly sessionDomains?: readonly string[];
  readonly previousError?: string;
  readonly request?: string;
  readonly extraNotes?: readonly string[];
  readonly onProgress?: (progress: DreamProgress) => void;
  readonly mode?: DreamRunMode;
}

export interface DreamRuntimeDeps {
  readonly agentDir: string;
  readonly openDreamRuntime?: typeof openDurableDreamRuntime;
  readonly gate: LeaderGate;
  readonly sharedState: SharedDreamState;
  readonly projectStateStore: DreamProjectStateStore;
  readonly captureStore: CaptureStore;
  readonly reviewStore: ReviewStore;
  readonly pendingWrites: PendingWrites;
  readonly changeLog: ChangeLog;
  readonly provenance: ProvenanceStore;
  readonly quarantine: QuarantineStore;
  readonly usage: UsageStore;
  readonly domainStores: DomainStores;
  readonly refreshStatus: (ctx: ExtensionContext) => Promise<void>;
  readonly showProgress: (ctx: ExtensionContext, progress: DreamProgress) => void;
  readonly clearProgress: (ctx: ExtensionContext) => void;
  readonly now: () => Date;
}

export type StartedDream =
  | { readonly started: false; readonly result: DreamLockedResult }
  | { readonly started: true; readonly promise: Promise<DreamLockedResult> };

export interface DreamRuntime {
  isRunning(): boolean;
  activeRun(): ActiveDreamRun | undefined;
  open(
    ctx: ExtensionContext,
    input: {
      readonly config: DualMemConfig;
      readonly projectKey: string;
      readonly model: DreamModelConfig;
      readonly mode?: DreamRunMode;
    },
  ): Promise<DreamRunRuntime>;
  runScheduled(
    ctx: ExtensionContext,
    input: DreamLockedInput & {
      readonly notices: Array<{ message: string; type: "info" | "warning" }>;
      readonly signal?: AbortSignal;
    },
  ): Promise<Awaited<ReturnType<typeof runDream>>>;
  startLocked(
    ctx: ExtensionContext,
    input: DreamLockedInput,
    hooks?: { readonly onStarted?: () => void },
  ): StartedDream;
  runLocked(ctx: ExtensionContext, input: DreamLockedInput): Promise<DreamLockedResult>;
  steer(projectKey: string, text: string): Promise<"steered" | "idle" | undefined>;
  enqueueHeartbeat(): void;
  interruptActive(): void;
  stop(): Promise<void>;
}

export function createDreamRuntime(deps: DreamRuntimeDeps): DreamRuntime {
  let running = false;
  let active: ActiveDreamRun | undefined;
  let liveSteer:
    | { readonly projectKey: string; readonly steer: (text: string) => Promise<void> }
    | undefined;

  const open = async (
    ctx: ExtensionContext,
    input: {
      readonly config: DualMemConfig;
      readonly projectKey: string;
      readonly model: DreamModelConfig;
      readonly mode?: DreamRunMode;
    },
  ): Promise<DreamRunRuntime> => {
    const dreamToolState: DreamToolState = {
      proposals: createBundleDreamProposalService({
        ctx,
        projectKey: input.projectKey,
        dataDir: input.config.dataDir,
        reviewStore: deps.reviewStore,
        userConfigPath: userConfigPath(deps.agentDir),
        domainStores: deps.domainStores,
        changeLog: deps.changeLog,
        provenance: deps.provenance,
        writePolicy: input.config.writePolicy,
        onConfigChanged: async () => {
          await deps.refreshStatus(ctx).catch(() => undefined);
        },
      }),
    };
    const contextWindow = ctx.modelRegistry?.find?.(
      input.model.provider,
      input.model.id,
    )?.contextWindow;
    let runtime: Awaited<ReturnType<typeof openDurableDreamRuntime>>;
    try {
      runtime = await (deps.openDreamRuntime ?? openDurableDreamRuntime)({
        directory: join(input.config.dataDir, "dream-durable", encodeProjectKey(input.projectKey)),
        projectKey: input.projectKey,
        model: input.model,
        models: createDurableDreamModels(ctx.modelRegistry),
        mode: input.mode ?? "full",
        ...(contextWindow === undefined ? {} : { contextWindow }),
        dreamTools: { state: dreamToolState, createExtension: createDreamToolExtension },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Durable dream runtime unavailable: ${detail}. Install or repair @earendil-works/pi-durable, verify dream.model, and check that the dream data directory is writable. The local dream fallback was removed.`,
      );
    }
    const steer = (text: string): Promise<void> => runtime.steer(text);
    liveSteer = { projectKey: input.projectKey, steer };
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
        if (liveSteer?.steer === steer) liveSteer = undefined;
      },
    };
  };

  const runScheduled = async (
    ctx: ExtensionContext,
    input: DreamLockedInput & {
      readonly notices: Array<{ message: string; type: "info" | "warning" }>;
      readonly signal?: AbortSignal;
    },
  ): Promise<Awaited<ReturnType<typeof runDream>>> => {
    const model = input.config.dream?.model ?? null;
    if (model === null) throw new Error("scheduled dream requires dream.model");
    const { notices } = input;
    const lastDreamState =
      deps.sharedState.cached(input.projectKey) ??
      (await deps.projectStateStore.load(input.projectKey).catch(() => undefined));
    try {
      const report = await runDream({
        ctx,
        config: input.config,
        ...(input.sessionDomains === undefined ? {} : { sessionDomains: input.sessionDomains }),
        projectKey: input.projectKey,
        projectRoot: input.projectRoot,
        agentDir: deps.agentDir,
        domainStores: deps.domainStores,
        captureStore: deps.captureStore,
        reviewStore: deps.reviewStore,
        pendingWrites: deps.pendingWrites,
        changeLog: deps.changeLog,
        provenance: deps.provenance,
        quarantine: deps.quarantine,
        usage: deps.usage,
        modelLabel: `${model.provider}/${model.id}`,
        mode: input.mode ?? "full",
        now: deps.now,
        ...(input.previousError === undefined ? {} : { previousError: input.previousError }),
        ...(input.request === undefined ? {} : { request: input.request }),
        ...(lastDreamState?.last === undefined ? {} : { lastDream: lastDreamState.last }),
        ...(input.extraNotes === undefined ? {} : { extraNotes: input.extraNotes }),
        onChanged: deps.refreshStatus,
        onNotice: (message, type) => notices.push({ message, type }),
        ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        openRuntime: async () => {
          deps.gate.requireLeader(input.projectKey);
          await deps.gate.assertLeadership(input.projectKey);
          return open(ctx, {
            config: input.config,
            projectKey: input.projectKey,
            model,
            mode: input.mode ?? "full",
          });
        },
        assertOwnership: async () => {
          await deps.gate.assertLeadership(input.projectKey);
        },
      });
      return report;
    } finally {
      await deps.refreshStatus(ctx).catch(() => undefined);
    }
  };

  const startLocked = (
    ctx: ExtensionContext,
    input: DreamLockedInput,
    hooks?: { readonly onStarted?: () => void },
  ): StartedDream => {
    if (running) {
      return {
        started: false,
        result: {
          ok: false,
          overlap: true,
          overlapReason: "running",
          error: "Dream is already running for this project.",
        },
      };
    }
    if (!deps.gate.holdsLease(input.projectKey)) {
      return {
        started: false,
        result: {
          ok: false,
          overlap: true,
          overlapReason: "lease",
          error: "Dream is coordinated by another session for this project.",
        },
      };
    }
    running = true;
    const controller = new AbortController();
    const model = input.config.dream?.model ?? null;
    const modelLabel = model === null ? undefined : `${model.provider}/${model.id}`;
    const domains = resolveActiveDomains(input.config, input.sessionDomains);
    const run: ActiveDreamRun = {
      runId: randomUUID(),
      projectKey: input.projectKey,
      sessionId: ctx.sessionManager.getSessionId(),
      startedAt: deps.now().toISOString(),
      ...(modelLabel === undefined ? {} : { modelLabel }),
      domains,
      controller,
      ownsLock: false,
      interrupted: false,
      finished: false,
    };
    active = run;
    const initialProgress: DreamProgress = {
      outcome: "running",
      stage: "scanning",
      ...(modelLabel === undefined ? {} : { model: modelLabel }),
      project: input.projectKey,
    };
    run.latestProgress = initialProgress;
    deps.showProgress(ctx, initialProgress);
    const notices: Array<{ message: string; type: "info" | "warning" }> = [];
    const promise = (async (): Promise<DreamLockedResult> => {
      await deps.refreshStatus(ctx).catch(() => undefined);
      let outcome: DreamProjectOutcome = "failed";
      let reportPath: string | undefined;
      let errorMessage: string | undefined;
      let lockContention = false;
      try {
        const report = await runScheduled(ctx, {
          ...input,
          notices,
          signal: controller.signal,
          onProgress: (progress) => {
            run.latestProgress = progress;
            if (progress.outcome === "running") {
              run.ownsLock = true;
              deps.sharedState.enqueueActive(run, progress);
            }
            deps.showProgress(ctx, progress);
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
          deps.showProgress(ctx, busyProgress);
          return {
            ok: false,
            overlap: true,
            overlapReason: "lock",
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
          ...(report.fingerprint === undefined ? {} : { fingerprint: report.fingerprint }),
          ...(report.error === undefined ? {} : { error: report.error }),
          ...(report.skipReason === undefined ? {} : { skipReason: report.skipReason }),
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
        deps.showProgress(ctx, failedProgress);
        return {
          ok: false,
          ...(aborted ? { cancelled: true } : {}),
          error: message,
        };
      } finally {
        if (!lockContention) {
          await deps.sharedState
            .finishRun(run, outcome, reportPath, errorMessage)
            .catch(() => undefined);
        }
        deps.clearProgress(ctx);
        if (active === run) active = undefined;
        running = false;
        await deps.refreshStatus(ctx).catch(() => undefined);
        for (const notice of notices) ctx.ui.notify(notice.message, notice.type);
      }
    })();
    run.promise = promise;
    hooks?.onStarted?.();
    return { started: true, promise };
  };

  const runLocked = async (
    ctx: ExtensionContext,
    input: DreamLockedInput,
  ): Promise<DreamLockedResult> => {
    const started = startLocked(ctx, input);
    if (!started.started) return started.result;
    return started.promise;
  };

  const steer = async (
    projectKey: string,
    text: string,
  ): Promise<"steered" | "idle" | undefined> => {
    if (liveSteer === undefined || liveSteer.projectKey !== projectKey) return undefined;
    try {
      await liveSteer.steer(text);
      return "steered";
    } catch (error) {
      if (error instanceof Error && error.name === "ConversationIdle") return "idle";
      throw error;
    }
  };

  const interruptActive = (): void => {
    if (active === undefined || active.finished) return;
    active.interrupted = true;
    active.controller.abort();
  };

  return {
    isRunning: () => running,
    activeRun: () => active,
    open,
    runScheduled,
    startLocked,
    runLocked,
    steer,
    enqueueHeartbeat: () => {
      const run = active;
      if (run !== undefined && run.latestProgress !== undefined) {
        deps.sharedState.enqueueActive(run, run.latestProgress);
      }
    },
    interruptActive,
    stop: async () => {
      const run = active;
      if (run === undefined) return;
      interruptActive();
      await run.promise?.catch(() => undefined);
    },
  };
}
