/**
 * Session-end dream trigger: a debounced background dream run after an agent
 * settles, only when conversation captures changed since the last attempt.
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DualMemConfig } from "./config.js";
import { encodeProjectKey } from "./project-key.js";

export const DREAM_SESSION_END_DEBOUNCE_MS = 30_000;
export const DREAM_SESSION_END_MIN_INTERVAL_MS = 10 * 60_000;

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
    const temp = `${path}.tmp`;
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temp, path);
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
  readonly analyze: (ctx: ExtensionContext, projectKey: string) => Promise<{ activityKey: string }>;
  readonly isBusy: () => boolean;
  readonly canWriteState?: () => boolean;
  readonly run: (
    ctx: ExtensionContext,
    input: SessionEndDreamRunInput,
  ) => Promise<SessionEndDreamRunResult>;
  readonly now?: () => Date;
  readonly debounceMs?: number;
  readonly minIntervalMs?: number;
}

export class SessionEndDreamScheduler {
  private readonly options: SessionEndDreamSchedulerOptions;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private context: ExtensionContext | undefined;
  private ticking = false;
  private readonly prepared = new Set<string>();

  constructor(options: SessionEndDreamSchedulerOptions) {
    this.options = options;
  }

  stop(): void {
    this.cancel();
    this.context = undefined;
    this.prepared.clear();
  }

  cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick().catch(() => undefined);
    }, delayMs);
    this.timer.unref?.();
  }

  async prepare(ctx: ExtensionContext): Promise<void> {
    if (this.options.canWriteState?.() === false) return;
    const config = this.options.getConfig();
    if (config.dream?.sessionEnd?.enabled !== true || config.dream.model === null) return;
    const project = await this.options.getProject(ctx);
    if (project === undefined) return;
    const key = `${config.dataDir}\u0000${project.projectKey}`;
    if (this.prepared.has(key)) return;
    const existing = await this.options.store.load(project.projectKey);
    if (existing === undefined) {
      const activity = await this.options.analyze(ctx, project.projectKey);
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(project.projectKey, {
        version: 2,
        projectKey: project.projectKey,
        lastActivityKey: activity.activityKey,
      });
    }
    this.prepared.add(key);
  }

  noteSettled(ctx: ExtensionContext): void {
    if (this.options.canWriteState?.() === false) return;
    const config = this.options.getConfig();
    if (config.dream?.sessionEnd?.enabled !== true) return;
    this.context = ctx;
    const debounceMs = this.options.debounceMs ?? DREAM_SESSION_END_DEBOUNCE_MS;
    this.schedule(debounceMs);
  }

  async tick(): Promise<void> {
    if (this.options.canWriteState?.() === false) return;
    if (this.ticking) return;
    const ctx = this.context;
    if (ctx === undefined) return;
    const config = this.options.getConfig();
    const sessionEnd = config.dream?.sessionEnd;
    if (sessionEnd?.enabled !== true || config.dream?.model == null) return;
    if (this.options.isBusy()) return;
    this.ticking = true;
    try {
      const project = await this.options.getProject(ctx);
      if (project === undefined) return;
      const now = this.options.now?.() ?? new Date();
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
    } finally {
      this.ticking = false;
    }
  }
}
