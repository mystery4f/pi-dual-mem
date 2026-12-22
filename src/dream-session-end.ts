/**
 * Session-end dream trigger: any session records shared project activity when
 * it settles; the project coordinator owns the single debounce timer and runs
 * after a project-wide quiet window, respecting the minimum interval.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DualMemConfig } from "./config.js";
import type { DreamProjectActivityStore, DreamRerunRequestStore } from "./dream-activity.js";
import { renameWithRetry, withFileLock } from "./file-lock.js";
import { encodeProjectKey } from "./project-key.js";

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
    let raw: string;
    try {
      raw = await readFile(this.pathFor(projectKey), "utf8");
    } catch {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        (parsed as { version?: unknown }).version !== 2 ||
        typeof (parsed as { projectKey?: unknown }).projectKey !== "string"
      ) {
        return undefined;
      }
      return parsed as SessionEndDreamState;
    } catch {
      return undefined;
    }
  }

  async save(projectKey: string, state: SessionEndDreamState): Promise<void> {
    const path = this.pathFor(projectKey);
    await mkdir(dirname(path), { recursive: true });
    await withFileLock(`${path}.lock`, () => this.writeUnlocked(path, state));
  }

  async update(
    projectKey: string,
    updater: (current: SessionEndDreamState | undefined) => SessionEndDreamState,
  ): Promise<SessionEndDreamState> {
    const path = this.pathFor(projectKey);
    await mkdir(dirname(path), { recursive: true });
    return withFileLock(`${path}.lock`, async () => {
      const current = await this.load(projectKey);
      const next = updater(current);
      await this.writeUnlocked(path, next);
      return next;
    });
  }

  private async writeUnlocked(path: string, state: SessionEndDreamState): Promise<void> {
    const temp = `${path}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
      await renameWithRetry(temp, path);
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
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
  }

  cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private debounceMs(): number {
    return this.options.debounceMs ?? DREAM_SESSION_END_DEBOUNCE_MS;
  }

  private pollMs(): number {
    return Math.max(1, this.options.pollMs ?? DREAM_SESSION_END_POLL_MS);
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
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

  async prepare(ctx: ExtensionContext): Promise<void> {
    if (this.options.canWriteState?.() === false) return;
    const config = this.options.getConfig();
    if (config.dream?.sessionEnd?.enabled !== true || config.dream.model === null) return;
    const project = await this.options.getProject(ctx);
    if (project === undefined) return;
    this.stopped = false;
    this.context = ctx;
    const key = `${config.dataDir}\u0000${project.projectKey}`;
    if (this.prepared.has(key)) return;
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
    }
    this.prepared.add(key);
    if (this.options.activityStore !== undefined) this.schedulePoll();
  }

  noteSettled(ctx: ExtensionContext): void {
    if (this.options.canWriteState?.() === false) return;
    const config = this.options.getConfig();
    if (config.dream?.sessionEnd?.enabled !== true) return;
    this.context = ctx;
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
    if (this.tickPromise !== undefined) return;
    const work = this.runTick();
    this.tickPromise = work;
    try {
      await work;
    } finally {
      if (this.tickPromise === work) this.tickPromise = undefined;
    }
  }

  private async runTick(): Promise<void> {
    if (this.options.canWriteState?.() === false) return;
    const ctx = this.context;
    if (ctx === undefined) return;
    const config = this.options.getConfig();
    const sessionEnd = config.dream?.sessionEnd;
    if (sessionEnd?.enabled !== true || config.dream?.model == null) return;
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
      if (!this.stopped) this.options.onTrigger?.();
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
      this.schedulePoll();
      return;
    }
    if (marker === undefined) {
      this.schedulePoll();
      return;
    }
    if (
      this.lastEnqueuedActivityKey !== undefined &&
      state.lastAttemptAt !== this.lastEnqueuedAttemptAt
    ) {
      this.lastEnqueuedActivityKey = undefined;
      this.lastEnqueuedAttemptAt = undefined;
    }
    if (state.lastActivityKey === marker.activityKey) {
      this.lastEnqueuedActivityKey = undefined;
      this.lastEnqueuedAttemptAt = undefined;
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
      this.lastEnqueuedActivityKey = marker.activityKey;
      this.lastEnqueuedAttemptAt = state.lastAttemptAt;
    }
    const quietRemaining = marker.observedAtMs + this.debounceMs() - Date.now();
    if (quietRemaining > 0) {
      this.schedule(Math.min(quietRemaining, this.pollMs()));
      return;
    }
    if (state.lastActivityKey === marker.activityKey) {
      this.schedulePoll();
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
  }
}
