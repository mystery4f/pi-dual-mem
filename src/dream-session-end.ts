/**
 * Session-end dream trigger: any session records shared project activity when
 * it settles; the project coordinator owns the single debounce timer and
 * enqueues a coalesced rerun request once the project-wide quiet window and
 * minimum interval have passed. Before enqueueing, the scheduler runs the
 * deterministic memory-signal heuristic over the captures the light mode has
 * not read and records a `no-signal` skip when it finds no hint. The dispatcher
 * owns the actual run and outcome.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CaptureReadPosition, CaptureRecord, CaptureStore } from "./capture-store.js";
import { DEFAULT_CAPTURE_WINDOW, DEFAULT_CURATE_HEURISTICS, type DualMemConfig } from "./config.js";
import { hasCurateHint } from "./curate.js";
import type {
  DreamProjectActivity,
  DreamProjectActivityStore,
  DreamRerunRequestStore,
} from "./dream-activity.js";
import { writeDreamRunRecord, zeroDreamRunCost } from "./dream-run-records.js";
import type { DreamLockedResult } from "./dream-runtime.js";
import { encodeProjectKey } from "./project-key.js";
import { readSidecar, updateSidecar, writeSidecar } from "./project-sidecar.js";
import { resolveActiveDomains } from "./session-domains.js";

export const DREAM_SESSION_END_DEBOUNCE_MS = 30_000;
export const DREAM_SESSION_END_MIN_INTERVAL_MS = 10 * 60_000;
export const DREAM_SESSION_END_POLL_MS = 1_000;
/** Upper bound for idle polling, matching the shared-state backoff cap. */
export const DREAM_SESSION_END_MAX_IDLE_POLL_MS = 60_000;

/** Next idle poll delay: double from the base up to the 60-second cap. */
export function nextSessionEndIdleDelayMs(baseMs: number, currentMs: number): number {
  const base = Math.max(1, baseMs);
  const current = Math.max(base, currentMs);
  return Math.min(Math.max(base, DREAM_SESSION_END_MAX_IDLE_POLL_MS), current * 2);
}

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

export interface SessionEndTickInput {
  readonly config: DualMemConfig;
  readonly state: SessionEndDreamState | undefined;
  readonly marker: DreamProjectActivity | undefined;
  readonly now: Date;
  readonly debounceMs: number;
  readonly minIntervalMs: number;
  /** Wall-clock instant used for the quiet window; defaults to `now`. */
  readonly wallNowMs?: number;
}

export interface SessionEndTickPlan {
  readonly action: "none" | "wait" | "enqueue" | "skip";
  readonly delayMs?: number;
  readonly activityKey?: string;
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
/** Pure outcome transition shared by the dispatcher and session-end store. */
export function applySessionEndOutcome(
  current: SessionEndDreamState | undefined,
  projectKey: string,
  preActivityKey: string | undefined,
  result: DreamLockedResult,
  finishedAt: Date,
): SessionEndDreamState {
  const base: SessionEndDreamState =
    current !== undefined
      ? current
      : {
          version: 2,
          projectKey,
          ...(preActivityKey === undefined ? {} : { lastActivityKey: preActivityKey }),
        };
  if (result.cancelled === true) return base;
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
}

/** Stable key of project conversation capture IDs (tool records excluded). */
export function computeSessionEndActivityKey(input: SessionEndActivityInput): string {
  return createHash("sha256")
    .update(JSON.stringify([...input.captureIds].sort()))
    .digest("hex");
}

/** Pure plan of what the session-end scheduler should do on this tick. */
export function planSessionEndTick(input: SessionEndTickInput): SessionEndTickPlan {
  if (input.config.dream?.sessionEnd?.enabled !== true || input.config.dream.model === null) {
    return { action: "skip" };
  }
  if (input.state === undefined) return { action: "skip" };
  if (input.marker === undefined) return { action: "none" };
  if (input.state.lastActivityKey === input.marker.activityKey) return { action: "none" };
  const quietRemaining =
    input.marker.observedAtMs + input.debounceMs - (input.wallNowMs ?? input.now.getTime());
  if (quietRemaining > 0) return { action: "wait", delayMs: quietRemaining };
  if (input.state.lastAttemptAt !== undefined) {
    const last = Date.parse(input.state.lastAttemptAt);
    if (Number.isFinite(last) && input.now.getTime() - last < input.minIntervalMs) {
      const remaining = input.minIntervalMs - (input.now.getTime() - last);
      return { action: "wait", delayMs: remaining };
    }
  }
  return { action: "enqueue", activityKey: input.marker.activityKey };
}

/** Run-stats reason recorded when unread captures carry no deterministic memory hint. */
export const SESSION_END_NO_SIGNAL_REASON = "no-signal";

export interface SessionEndSignal {
  /** True when at least one unread user capture matches the curation heuristic. */
  readonly hasHint: boolean;
  /** Number of unread captures the heuristic examined. */
  readonly scanned: number;
}

export interface SessionEndSignalDomains {
  readonly activeDomains: readonly string[];
  readonly definedDomains: readonly string[];
}

/** Pure gate: does any unread user capture carry a deterministic memory hint? */
export function hasSessionEndHint(
  records: readonly CaptureRecord[],
  domains: SessionEndSignalDomains,
): boolean {
  return records.some(
    (record) =>
      record.kind === "user" && record.text !== undefined && hasCurateHint(record.text, domains),
  );
}

export interface SessionEndSignalReaderOptions {
  readonly captureStore: CaptureStore;
  readonly config: DualMemConfig;
  readonly projectKey: string;
  /** Light mode read position; captures at or before it were already processed. */
  readonly cursor?: CaptureReadPosition;
  readonly sessionDomains?: readonly string[];
}

/**
 * Run the sentence heuristic over the captures the light mode has not read yet.
 * Fails open to enqueue when the heuristic is disabled, when unread records sit
 * outside the scan window, or when the capture store cannot be read.
 */
export async function readSessionEndSignal(
  options: SessionEndSignalReaderOptions,
): Promise<SessionEndSignal> {
  if (!(options.config.curate?.heuristics ?? DEFAULT_CURATE_HEURISTICS)) {
    return { hasHint: true, scanned: 0 };
  }
  const snapshot = await options.captureStore.scanSnapshot(
    options.projectKey,
    undefined,
    options.config.capture?.window ?? DEFAULT_CAPTURE_WINDOW,
    options.cursor,
  );
  const scanned = snapshot.records.length;
  if (snapshot.outsideWindow > 0) return { hasHint: true, scanned };
  const activeDomains = resolveActiveDomains(options.config, options.sessionDomains);
  const definedDomains = Object.keys(options.config.domainDefinitions);
  return {
    hasHint: hasSessionEndHint(snapshot.records, { activeDomains, definedDomains }),
    scanned,
  };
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
  readonly activityStore: DreamProjectActivityStore;
  readonly rerunStore: DreamRerunRequestStore;
  readonly getConfig: () => DualMemConfig;
  readonly getProject: (
    ctx: ExtensionContext,
  ) => Promise<{ projectKey: string; root: string } | undefined>;
  readonly analyze: (
    ctx: ExtensionContext,
    projectKey: string,
  ) => Promise<{ activityKey: string; captureCount?: number }>;
  /**
   * Deterministic memory-signal probe run before a session-end enqueue. A
   * result with `hasHint: false` records a `no-signal` skip instead of
   * enqueueing; undefined (or a thrown error) keeps the old enqueue behavior.
   */
  readonly readSignal?: (
    ctx: ExtensionContext,
    projectKey: string,
  ) => Promise<SessionEndSignal | undefined>;
  readonly canWriteState?: () => boolean;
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
  private inFlight: Promise<void> | undefined;
  private again = false;
  private stopState = true;
  private context: ExtensionContext | undefined;
  private readonly prepared = new Set<string>();
  private lastEnqueuedActivityKey: string | undefined;
  private lastEnqueuedAttemptAt: string | undefined;
  private cachedConfig: DualMemConfig | undefined;
  private currentPollMs: number | undefined;

  constructor(options: SessionEndDreamSchedulerOptions) {
    this.options = options;
  }

  stop(): void {
    this.stopState = true;
    this.clearTimer();
    this.context = undefined;
    this.prepared.clear();
    this.lastEnqueuedActivityKey = undefined;
    this.lastEnqueuedAttemptAt = undefined;

    this.again = false;
    this.cachedConfig = undefined;
    this.currentPollMs = undefined;
  }

  cancel(): void {
    this.clearTimer();
    if (!this.stopState) this.arm(this.pollMs());
  }

  private debounceMs(): number {
    return Math.max(0, this.options.debounceMs ?? DREAM_SESSION_END_DEBOUNCE_MS);
  }

  private minIntervalMs(): number {
    return Math.max(0, this.options.minIntervalMs ?? DREAM_SESSION_END_MIN_INTERVAL_MS);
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
    this.currentPollMs = nextSessionEndIdleDelayMs(base, current);
  }

  private idleDelayMs(): number {
    this.growPollBackoff();
    return Math.max(this.pollMs(), this.currentPollMs ?? this.pollMs());
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private arm(delayMs: number): void {
    if (this.stopState) return;
    this.clearTimer();
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        void this.runTick();
      },
      Math.max(1, delayMs),
    );
    this.timer.unref?.();
  }

  private stopForDisabled(): void {
    this.stopState = true;
    this.clearTimer();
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
    const config = this.config();
    this.context = ctx;
    if (config.dream?.sessionEnd?.enabled !== true || config.dream.model === null) {
      this.stopForDisabled();
      return;
    }
    const project = await this.options.getProject(ctx);
    if (project === undefined) return;
    this.stopState = false;
    const key = `${config.dataDir}\u0000${project.projectKey}`;
    if (this.prepared.has(key)) {
      this.resetPollBackoff();
      this.ensureArmed(0);
      return;
    }
    const existing = await this.options.store.load(project.projectKey);
    if (existing === undefined) {
      const marker = await this.options.activityStore
        .load(project.projectKey)
        .catch(() => undefined);
      const activityKey =
        marker?.activityKey ?? (await this.options.analyze(ctx, project.projectKey)).activityKey;
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(project.projectKey, {
        version: 2,
        projectKey: project.projectKey,
        lastActivityKey: activityKey,
      });
    }
    this.prepared.add(key);
    this.resetPollBackoff();
    this.ensureArmed(0);
  }

  noteSettled(ctx: ExtensionContext): void {
    if (this.options.canWriteState?.() === false) return;
    const config = this.config();
    this.context = ctx;
    if (config.dream?.sessionEnd?.enabled !== true || config.dream.model === null) return;
    this.stopState = false;
    this.resetPollBackoff();
    this.arm(0);
  }

  private ensureArmed(delayMs: number): void {
    if (this.stopState) return;
    if (this.timer !== undefined || this.inFlight !== undefined) return;
    this.arm(delayMs);
  }

  async drain(): Promise<void> {
    await this.inFlight?.catch(() => undefined);
  }

  tick(): Promise<void> {
    return this.runTick();
  }

  private runTick(): Promise<void> {
    if (this.inFlight !== undefined) {
      this.again = true;
      return this.inFlight;
    }
    let nextDelay = this.pollMs();
    const work = this.tickOnce()
      .then((delayMs) => {
        nextDelay = delayMs;
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.inFlight === work) this.inFlight = undefined;
        if (this.stopState) return;
        if (this.again) {
          this.again = false;
          this.arm(0);
          return;
        }
        this.arm(nextDelay);
      });
    this.inFlight = work;
    return work;
  }

  /** Run one tick and return the delay until the next tick. */
  private async tickOnce(): Promise<number> {
    if (this.options.canWriteState?.() === false) return this.idleDelayMs();
    const ctx = this.context;
    if (ctx === undefined) return this.idleDelayMs();
    const config = this.config();
    if (config.dream?.sessionEnd?.enabled !== true || config.dream.model === null) {
      this.stopForDisabled();
      return this.pollMs();
    }
    try {
      const project = await this.options.getProject(ctx);
      if (project === undefined) return this.idleDelayMs();
      const now = this.options.now?.() ?? new Date();
      const marker = await this.options.activityStore
        .load(project.projectKey)
        .catch(() => undefined);
      let state = await this.options.store.load(project.projectKey).catch(() => undefined);
      if (state === undefined) {
        if (this.options.canWriteState?.() === false) return this.idleDelayMs();
        const activityKey =
          marker?.activityKey ?? (await this.options.analyze(ctx, project.projectKey)).activityKey;
        state = await this.options.store
          .save(project.projectKey, {
            version: 2,
            projectKey: project.projectKey,
            lastActivityKey: activityKey,
          })
          .then(() => this.options.store.load(project.projectKey))
          .catch(() => undefined);
        if (state === undefined) return this.idleDelayMs();
      }
      if (
        this.lastEnqueuedActivityKey !== undefined &&
        state.lastAttemptAt !== this.lastEnqueuedAttemptAt
      ) {
        this.lastEnqueuedActivityKey = undefined;
        this.lastEnqueuedAttemptAt = undefined;
      }
      if (state.lastActivityKey === marker?.activityKey) {
        this.lastEnqueuedActivityKey = undefined;
        this.lastEnqueuedAttemptAt = undefined;
      }
      const plan = planSessionEndTick({
        config,
        state,
        marker,
        now,
        debounceMs: this.debounceMs(),
        minIntervalMs: this.minIntervalMs(),
        wallNowMs: Date.now(),
      });
      if (plan.action === "wait") {
        return Math.min(Math.max(1, plan.delayMs ?? this.pollMs()), this.pollMs());
      }
      if (plan.action === "enqueue" && marker !== undefined) {
        const alreadyEnqueued =
          this.lastEnqueuedActivityKey === marker.activityKey &&
          this.lastEnqueuedAttemptAt === state.lastAttemptAt;
        if (!alreadyEnqueued) {
          const probe = this.options.readSignal;
          const signal =
            probe === undefined
              ? undefined
              : await probe(ctx, project.projectKey).catch(() => undefined);
          if (signal !== undefined && !signal.hasHint) {
            await this.options.store.save(project.projectKey, {
              ...state,
              lastActivityKey: marker.activityKey,
            });
            await writeDreamRunRecord(config.dataDir, {
              at: now.toISOString(),
              projectKey: project.projectKey,
              outcome: "skipped",
              modelCalls: 0,
              cost: zeroDreamRunCost(),
              reason: SESSION_END_NO_SIGNAL_REASON,
              scanned: signal.scanned,
              consumed: 0,
              mode: "light",
            });
            this.lastEnqueuedActivityKey = undefined;
            this.lastEnqueuedAttemptAt = undefined;
            this.resetPollBackoff();
            return this.pollMs();
          }
          await this.options.rerunStore.enqueue({
            projectKey: project.projectKey,
            sessionId: sessionIdOf(ctx),
            reason: "session-end",
            mode: "light",
            ...(this.options.now === undefined ? {} : { now: this.options.now }),
          });
          this.lastEnqueuedActivityKey = marker.activityKey;
          this.lastEnqueuedAttemptAt = state.lastAttemptAt;
          this.resetPollBackoff();

          this.options.onTrigger?.();
        }
        return this.pollMs();
      }
      if (plan.action === "none" && marker === undefined) return this.idleDelayMs();
      if (plan.action === "none") return this.idleDelayMs();
      return this.idleDelayMs();
    } catch {
      return this.idleDelayMs();
    }
  }
}
