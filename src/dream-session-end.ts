/**
 * Session-end dream trigger: any session records shared project activity when
 * it settles; the project coordinator owns the single debounce timer and runs
 * after a project-wide quiet window, respecting the minimum interval.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DualMemConfig } from "./config.js";
import type { DreamProjectActivityStore, DreamRerunRequestStore } from "./dream-activity.js";
import { encodeProjectKey } from "./project-key.js";
import { readSidecar, updateSidecar, writeSidecar } from "./project-sidecar.js";

export const DREAM_SESSION_END_DEBOUNCE_MS = 30_000;
export const DREAM_SESSION_END_MIN_INTERVAL_MS = 10 * 60_000;
export const DREAM_SESSION_END_POLL_MS = 100;

export interface SessionEndDreamState {
  readonly version: 2;
  readonly projectKey: string;
  readonly lastAttemptAt?: string;
  readonly lastSuccessAt?: string;
  readonly lastActivityKey?: string;
  readonly lastError?: string;
  readonly lastReportPath?: string;
}

export interface SessionEndActivityInput {
  readonly captureIds: readonly string[];
}

function parseSessionEndState(value: unknown): SessionEndDreamState | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    (value as { version?: unknown }).version !== 2 ||
    typeof (value as { projectKey?: unknown }).projectKey !== "string"
  ) {
    return undefined;
  }
  return value as SessionEndDreamState;
}

/** Stable key of project conversation capture IDs (tool records excluded). */
export function computeSessionEndActivityKey(input: SessionEndActivityInput): string {
  return createHash("sha256")
    .update(JSON.stringify([...input.captureIds].sort()))
    .digest("hex");
}

export class SessionEndDreamStateStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return join(this.dataDir, "dreams", "session-end", `${encodeProjectKey(projectKey)}.json`);
  }

  async load(projectKey: string): Promise<SessionEndDreamState | undefined> {
    return readSidecar(this.pathFor(projectKey), parseSessionEndState);
  }

  async save(projectKey: string, state: SessionEndDreamState): Promise<void> {
    await writeSidecar(this.pathFor(projectKey), state);
  }

  async update(
    projectKey: string,
    updater: (current: SessionEndDreamState | undefined) => SessionEndDreamState,
  ): Promise<SessionEndDreamState> {
    return updateSidecar(this.pathFor(projectKey), parseSessionEndState, updater);
  }
}

export interface SessionEndDreamRunInput {
  readonly projectKey: string;
  readonly projectRoot: string;
  readonly config: DualMemConfig;
  readonly previousError?: string;
}

export interface SessionEndDreamRunResult {
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly reportPath?: string;
  readonly error?: string;
  readonly overlap?: boolean;
}

export interface SessionEndDreamSchedulerOptions {
  readonly store: SessionEndDreamStateStore;
  readonly getConfig: () => DualMemConfig;
  readonly getProject: (
    ctx: ExtensionContext,
  ) => Promise<{ projectKey: string; root: string } | undefined>;
  readonly analyze: (
    ctx: ExtensionContext,
    projectKey: string,
  ) => Promise<{ activityKey: string; captureCount?: number }>;
  readonly isBusy: () => boolean;
  readonly canWriteState?: () => boolean;
  readonly run: (
    ctx: ExtensionContext,
    input: SessionEndDreamRunInput,
  ) => Promise<SessionEndDreamRunResult>;
  readonly activityStore?: DreamProjectActivityStore;
  readonly rerunStore?: DreamRerunRequestStore;
  readonly onTrigger?: () => void;
  readonly now?: () => Date;
  readonly debounceMs?: number;
  readonly minIntervalMs?: number;
  readonly pollMs?: number;
}

function sessionIdOf(ctx: ExtensionContext): string {
  try {
    return ctx.sessionManager.getSessionId();
  } catch {
    return "unknown-session";
  }
}

export class SessionEndDreamScheduler {
  private readonly options: SessionEndDreamSchedulerOptions;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private context: ExtensionContext | undefined;
  private tickPromise: Promise<void> | undefined;
  private stopped = true;
  private readonly prepared = new Set<string>();
  private lastEnqueuedActivityKey: string | undefined;
  private lastEnqueuedAttemptAt: string | undefined;
  private triggeredReadyKey: string | undefined;
  private tickAgain = false;
  private debounceCancelled = false;
  private cachedConfig: DualMemConfig | undefined;
  private pendingTrigger = false;
  private currentPollMs: number | undefined;

  constructor(options: SessionEndDreamSchedulerOptions) {
    this.options = options;
  }

  stop(): void {
    this.stopped = true;
    this.cancel();
    this.context = undefined;
    this.prepared.clear();
    this.lastEnqueuedActivityKey = undefined;
    this.lastEnqueuedAttemptAt = undefined;
    this.triggeredReadyKey = undefined;
    this.tickAgain = false;
    this.debounceCancelled = false;
    this.cachedConfig = undefined;
    this.pendingTrigger = false;
    this.currentPollMs = undefined;
  }

  cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.debounceCancelled = true;
    if (!this.stopped && this.options.activityStore !== undefined) {
      this.schedulePoll();
    }
  }

  private debounceMs(): number {
    return this.options.debounceMs ?? DREAM_SESSION_END_DEBOUNCE_MS;
  }

  private pollMs(): number {
    return Math.max(1, this.options.pollMs ?? DREAM_SESSION_END_POLL_MS);
  }

  private config(): DualMemConfig {
    this.cachedConfig ??= this.options.getConfig();
    return this.cachedConfig;
  }

  private resetPollBackoff(): void {
    this.currentPollMs = this.pollMs();
  }

  private growPollBackoff(): void {
    const base = this.pollMs();
    const current = this.currentPollMs ?? base;
    this.currentPollMs = Math.min(Math.max(base, 60_000), Math.max(base, current * 2));
  }

  private markChanged(): void {
    this.pendingTrigger = true;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.debounceCancelled = false;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick().catch(() => undefined);
    }, delayMs);
    this.timer.unref?.();
  }

  private schedulePoll(): void {
    this.schedule(this.pollMs());
  }

  private scheduleIdlePoll(): void {
    this.growPollBackoff();
    this.schedule(Math.max(this.pollMs(), this.currentPollMs ?? this.pollMs()));
  }

  private stopForDisabled(): void {
    this.stopped = true;
    this.cancel();
  }

  async refreshConfig(): Promise<void> {
    this.cachedConfig = undefined;
    const config = this.config();
    const enabled = config.dream?.sessionEnd?.enabled === true && config.dream.model !== null;
    if (!enabled) {
      this.stopForDisabled();
      return;
    }
    const ctx = this.context;
    if (ctx !== undefined) await this.prepare(ctx);
  }

  async prepare(ctx: ExtensionContext): Promise<void> {
    if (this.options.canWriteState?.() === false) return;
    const config = this.options.getConfig();
    this.cachedConfig = config;
    this.context = ctx;
    if (config.dream?.sessionEnd?.enabled !== true || config.dream.model === null) {
      this.stopForDisabled();
      return;
    }
    const project = await this.options.getProject(ctx);
    if (project === undefined) return;
    this.stopped = false;
    this.debounceCancelled = false;
    const key = `${config.dataDir}\u0000${project.projectKey}`;
    if (this.prepared.has(key)) {
      this.resetPollBackoff();
      if (this.options.activityStore !== undefined) this.schedulePoll();
      return;
    }
    const existing = await this.options.store.load(project.projectKey);
    if (existing === undefined) {
      const activityKey =
        this.options.activityStore !== undefined
          ? ((await this.options.activityStore.load(project.projectKey))?.activityKey ??
            (await this.options.analyze(ctx, project.projectKey)).activityKey)
          : (await this.options.analyze(ctx, project.projectKey)).activityKey;
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(project.projectKey, {
        version: 2,
        projectKey: project.projectKey,
        lastActivityKey: activityKey,
      });
      this.markChanged();
    }
    this.prepared.add(key);
    this.resetPollBackoff();
    if (this.options.activityStore !== undefined) this.schedulePoll();
  }

  noteSettled(ctx: ExtensionContext): void {
    if (this.options.canWriteState?.() === false) return;
    const config = this.options.getConfig();
    this.cachedConfig = config;
    this.context = ctx;
    if (config.dream?.sessionEnd?.enabled !== true || config.dream.model === null) return;
    this.stopped = false;
    this.debounceCancelled = false;
    this.resetPollBackoff();
    if (this.options.activityStore !== undefined) {
      this.schedule(0);
    } else {
      this.schedule(this.debounceMs());
    }
  }

  async drain(): Promise<void> {
    await this.tickPromise?.catch(() => undefined);
  }

  async tick(): Promise<void> {
    if (this.tickPromise !== undefined) {
      this.tickAgain = true;
      return this.tickPromise;
    }
    let failed = false;
    const work = this.runTick().catch(() => {
      failed = true;
    });
    this.tickPromise = work;
    try {
      await work;
    } finally {
      if (this.tickPromise === work) this.tickPromise = undefined;
      if (!this.stopped) {
        if (this.tickAgain) {
          this.tickAgain = false;
          if (!this.debounceCancelled) this.schedule(0);
        }
        if (this.timer === undefined) {
          if (this.options.activityStore !== undefined) this.schedulePoll();
          else if (failed && !this.debounceCancelled) this.schedule(this.debounceMs());
        }
      }
    }
  }

  private async runTick(): Promise<void> {
    if (this.options.canWriteState?.() === false) return;
    const ctx = this.context;
    if (ctx === undefined) return;
    const config = this.config();
    const sessionEnd = config.dream?.sessionEnd;
    if (sessionEnd?.enabled !== true || config.dream?.model == null) return;
    this.pendingTrigger = false;
    try {
      const project = await this.options.getProject(ctx);
      if (project === undefined) return;
      const now = this.options.now?.() ?? new Date();
      if (this.options.activityStore !== undefined) {
        await this.tickShared(ctx, project, config, now);
      } else {
        await this.tickLegacy(ctx, project, config, now);
      }
    } finally {
      const changed = this.pendingTrigger;
      this.pendingTrigger = false;
      if (!this.stopped && changed) this.options.onTrigger?.();
    }
  }

  private async tickShared(
    ctx: ExtensionContext,
    project: { projectKey: string; root: string },
    config: DualMemConfig,
    now: Date,
  ): Promise<void> {
    const activityStore = this.options.activityStore;
    if (activityStore === undefined) return;
    const marker = await activityStore.load(project.projectKey);
    const state = await this.options.store.load(project.projectKey);
    if (state === undefined) {
      const activityKey =
        marker?.activityKey ?? (await this.options.analyze(ctx, project.projectKey)).activityKey;
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(project.projectKey, {
        version: 2,
        projectKey: project.projectKey,
        lastActivityKey: activityKey,
      });
      this.markChanged();
      this.resetPollBackoff();
      this.schedulePoll();
      return;
    }
    if (marker === undefined) {
      this.scheduleIdlePoll();
      return;
    }
    if (
      this.lastEnqueuedActivityKey !== undefined &&
      state.lastAttemptAt !== this.lastEnqueuedAttemptAt
    ) {
      this.lastEnqueuedActivityKey = undefined;
      this.lastEnqueuedAttemptAt = undefined;
      this.triggeredReadyKey = undefined;
    }
    if (state.lastActivityKey === marker.activityKey) {
      this.lastEnqueuedActivityKey = undefined;
      this.lastEnqueuedAttemptAt = undefined;
      this.triggeredReadyKey = undefined;
    }
    if (
      this.options.rerunStore !== undefined &&
      state.lastActivityKey !== marker.activityKey &&
      this.lastEnqueuedActivityKey !== marker.activityKey
    ) {
      await this.options.rerunStore.enqueue({
        projectKey: project.projectKey,
        sessionId: sessionIdOf(ctx),
        reason: "session-end",
        ...(this.options.now === undefined ? {} : { now: this.options.now }),
      });
      this.markChanged();
      this.resetPollBackoff();
      this.lastEnqueuedActivityKey = marker.activityKey;
      this.lastEnqueuedAttemptAt = state.lastAttemptAt;
    }
    const quietRemaining = marker.observedAtMs + this.debounceMs() - Date.now();
    if (quietRemaining > 0) {
      this.schedule(Math.min(quietRemaining, this.pollMs()));
      return;
    }
    if (state.lastActivityKey === marker.activityKey) {
      this.scheduleIdlePoll();
      return;
    }
    if (state.lastAttemptAt !== undefined) {
      const last = Date.parse(state.lastAttemptAt);
      const minInterval = this.options.minIntervalMs ?? DREAM_SESSION_END_MIN_INTERVAL_MS;
      if (Number.isFinite(last) && now.getTime() - last < minInterval) {
        const remaining = minInterval - (now.getTime() - last);
        this.schedule(Math.min(Math.max(1, remaining), this.pollMs()));
        return;
      }
    }
    if (this.options.rerunStore !== undefined) {
      if (this.triggeredReadyKey !== marker.activityKey) {
        this.triggeredReadyKey = marker.activityKey;
        this.markChanged();
      }
      this.schedulePoll();
      return;
    }
    if (this.options.isBusy()) {
      this.schedulePoll();
      return;
    }
    const activityKey = marker.activityKey;
    const result = await this.options.run(ctx, {
      projectKey: project.projectKey,
      projectRoot: project.root,
      config,
      ...(state.lastError === undefined ? {} : { previousError: state.lastError }),
    });
    if (result.cancelled === true) {
      this.schedulePoll();
      return;
    }
    if (result.overlap === true) {
      this.schedulePoll();
      return;
    }
    if (result.ok) {
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(project.projectKey, {
        version: 2,
        projectKey: project.projectKey,
        lastAttemptAt: now.toISOString(),
        lastSuccessAt: now.toISOString(),
        lastActivityKey: activityKey,
        ...(result.reportPath === undefined ? {} : { lastReportPath: result.reportPath }),
      });
      this.markChanged();
      this.resetPollBackoff();
      this.schedulePoll();
      return;
    }
    if (this.options.canWriteState?.() === false) return;
    await this.options.store.save(project.projectKey, {
      version: 2,
      projectKey: project.projectKey,
      lastAttemptAt: now.toISOString(),
      lastActivityKey: state.lastActivityKey,
      lastError: result.error ?? "session-end dream failed",
      ...(state.lastSuccessAt === undefined ? {} : { lastSuccessAt: state.lastSuccessAt }),
      ...(state.lastReportPath === undefined ? {} : { lastReportPath: state.lastReportPath }),
    });
    this.markChanged();
    this.resetPollBackoff();
    this.schedulePoll();
  }

  private async tickLegacy(
    ctx: ExtensionContext,
    project: { projectKey: string; root: string },
    config: DualMemConfig,
    now: Date,
  ): Promise<void> {
    if (this.options.isBusy()) return;
    const activity = await this.options.analyze(ctx, project.projectKey);
    const state = await this.options.store.load(project.projectKey);
    if (state === undefined) {
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(project.projectKey, {
        version: 2,
        projectKey: project.projectKey,
        lastActivityKey: activity.activityKey,
      });
      this.markChanged();
      return;
    }
    if (state.lastActivityKey === activity.activityKey) return;
    if (state.lastAttemptAt !== undefined) {
      const last = Date.parse(state.lastAttemptAt);
      const minInterval = this.options.minIntervalMs ?? DREAM_SESSION_END_MIN_INTERVAL_MS;
      if (Number.isFinite(last) && now.getTime() - last < minInterval) {
        const remaining = minInterval - (now.getTime() - last);
        this.schedule(Math.max(1, Math.min(minInterval, remaining)));
        return;
      }
    }
    const result = await this.options.run(ctx, {
      projectKey: project.projectKey,
      projectRoot: project.root,
      config,
      ...(state.lastError === undefined ? {} : { previousError: state.lastError }),
    });
    if (result.cancelled === true) return;
    if (result.overlap === true) return;
    if (result.ok) {
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(project.projectKey, {
        version: 2,
        projectKey: project.projectKey,
        lastAttemptAt: now.toISOString(),
        lastSuccessAt: now.toISOString(),
        lastActivityKey: activity.activityKey,
        ...(result.reportPath === undefined ? {} : { lastReportPath: result.reportPath }),
      });
      this.markChanged();
      return;
    }
    if (this.options.canWriteState?.() === false) return;
    await this.options.store.save(project.projectKey, {
      version: 2,
      projectKey: project.projectKey,
      lastAttemptAt: now.toISOString(),
      lastActivityKey: state.lastActivityKey,
      lastError: result.error ?? "session-end dream failed",
      ...(state.lastSuccessAt === undefined ? {} : { lastSuccessAt: state.lastSuccessAt }),
      ...(state.lastReportPath === undefined ? {} : { lastReportPath: state.lastReportPath }),
    });
    this.markChanged();
  }
}
