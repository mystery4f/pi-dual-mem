/**
 * Nightly dream trigger: configuration helpers, persisted schedule state and a
 * coordinator-owned timer. A missed window beyond the grace period is recorded
 * as `missed` and queued once for catch-up on the next scheduling tick (including
 * session start); without a live session no daemon exists.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DualMemConfig } from "./config.js";
import type { DreamRerunRequestStore } from "./dream-activity.js";
import { encodeProjectKey } from "./project-key.js";
import { readSidecar, updateSidecar, writeSidecar } from "./project-sidecar.js";

function sessionIdOf(ctx: ExtensionContext): string {
  try {
    return ctx.sessionManager.getSessionId();
  } catch {
    return "unknown-session";
  }
}
export const DREAM_NIGHTLY_DEFAULT_AT = "03:00";
export const DREAM_NIGHTLY_POLL_MS = 60_000;
export const DREAM_NIGHTLY_MISSED_GRACE_MS = 5 * 60_000;
export const DREAM_NIGHTLY_BACKOFF_BASE_MS = 60 * 60_000;
export const DREAM_NIGHTLY_BACKOFF_MAX_MS = 24 * 60 * 60_000;
export const DREAM_NIGHTLY_MAX_ENTRIES = 200;
export const DREAM_NIGHTLY_MAX_INPUT_CHARS = 24_000;

export type NightlySkipReason = "missed" | "overlap" | "unchanged" | "budget" | "empty";

export interface NightlySkipRecord {
  readonly at: string;
  readonly scheduledFor: string;
  readonly reason: NightlySkipReason;
  readonly detail?: string;
}

export interface NightlyMissedCatchUp {
  readonly scheduledFor: string;
  readonly recordedAt: string;
}

export interface NightlyScheduleState {
  readonly version: 1;
  readonly projectKey: string;
  /** The next nightly slot, or the next retry after a failed run. */
  readonly nextRunAt: string;
  readonly nextRunKind: "nightly" | "retry";
  readonly lastAttemptAt?: string;
  readonly lastSuccessAt?: string;
  readonly lastError?: string;
  readonly failureCount: number;
  readonly lastFingerprint?: string;
  readonly lastReportPath?: string;
  readonly missedCatchUp?: NightlyMissedCatchUp;
  readonly skipped: readonly NightlySkipRecord[];
}

function parseNightlyScheduleState(value: unknown): NightlyScheduleState | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    (value as { version?: unknown }).version !== 1 ||
    typeof (value as { projectKey?: unknown }).projectKey !== "string" ||
    typeof (value as { nextRunAt?: unknown }).nextRunAt !== "string" ||
    ((value as { nextRunKind?: unknown }).nextRunKind !== "nightly" &&
      (value as { nextRunKind?: unknown }).nextRunKind !== "retry")
  ) {
    return undefined;
  }
  const missedCatchUp = (value as { missedCatchUp?: unknown }).missedCatchUp;
  if (
    missedCatchUp !== undefined &&
    (typeof missedCatchUp !== "object" ||
      missedCatchUp === null ||
      typeof (missedCatchUp as { scheduledFor?: unknown }).scheduledFor !== "string" ||
      typeof (missedCatchUp as { recordedAt?: unknown }).recordedAt !== "string")
  ) {
    return undefined;
  }
  return value as NightlyScheduleState;
}

export interface DreamFingerprintLibrary {
  readonly location: string;
  readonly entries: readonly {
    readonly name: string;
    readonly description: string;
    readonly type: string;
    readonly body: string;
  }[];
}

export interface DreamFingerprintCapture {
  readonly id: string;
  readonly text?: string;
  readonly thinking?: string;
  readonly tool?: {
    readonly name: string;
    readonly outcome: string;
    readonly path?: string;
    readonly error?: string;
    readonly target?: string;
  };
}

export interface DreamInputStats {
  readonly fingerprint: string;
  readonly entryCount: number;
  readonly inputChars: number;
  readonly captureCount: number;
}

export function parseNightlyTime(value: string): { hours: number; minutes: number } | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (match === null) return undefined;
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

export function nextNightlyRun(at: string, from: Date): Date {
  const parsed = parseNightlyTime(at);
  if (parsed === undefined) throw new Error(`Invalid nightly time "${at}"; expected HH:MM`);
  const next = new Date(from);
  next.setSeconds(0, 0);
  next.setHours(parsed.hours, parsed.minutes, 0, 0);
  if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

export function nightlyBackoffMs(failureCount: number): number {
  const exponent = Math.max(0, failureCount - 1);
  return Math.min(DREAM_NIGHTLY_BACKOFF_MAX_MS, DREAM_NIGHTLY_BACKOFF_BASE_MS * 2 ** exponent);
}

export function initialNightlyState(
  projectKey: string,
  at: string,
  now: Date,
): NightlyScheduleState {
  return {
    version: 1,
    projectKey,
    nextRunAt: nextNightlyRun(at, now).toISOString(),
    nextRunKind: "nightly",
    failureCount: 0,
    skipped: [],
  };
}

function withoutMissedCatchUp(state: NightlyScheduleState): NightlyScheduleState {
  const { missedCatchUp: _omitted, ...rest } = state;
  return rest;
}

function skipState(
  state: NightlyScheduleState,
  at: string,
  now: Date,
  reason: NightlySkipReason,
  detail?: string,
): NightlyScheduleState {
  const record: NightlySkipRecord = {
    at: now.toISOString(),
    scheduledFor: state.nextRunAt,
    reason,
    ...(detail === undefined ? {} : { detail }),
  };
  return {
    ...withoutMissedCatchUp(state),
    nextRunAt: nextNightlyRun(at, now).toISOString(),
    nextRunKind: "nightly",
    skipped: [...state.skipped, record].slice(-20),
  };
}

export function formatNightlySkip(record: NightlySkipRecord): string {
  return `Scheduled dream skipped (${record.reason}) at ${record.at} for ${record.scheduledFor}${record.detail === undefined ? "" : `: ${record.detail}`}`;
}

function budgetIssue(entryCount: number, inputChars: number): string | undefined {
  if (entryCount > DREAM_NIGHTLY_MAX_ENTRIES) {
    return `entries ${entryCount} exceed the nightly budget of ${DREAM_NIGHTLY_MAX_ENTRIES}`;
  }
  if (inputChars > DREAM_NIGHTLY_MAX_INPUT_CHARS) {
    return `input ${inputChars} characters exceed the nightly budget of ${DREAM_NIGHTLY_MAX_INPUT_CHARS}`;
  }
  return undefined;
}

export interface NightlyPlanInput {
  readonly state: NightlyScheduleState | undefined;
  readonly at: string;
  readonly now: Date;
  readonly busy: boolean;
  readonly unchanged: boolean;
  readonly entryCount: number;
  readonly inputChars: number;
  readonly captureCount: number;
}

export type NightlyPlan =
  | { readonly action: "initialize"; readonly state: NightlyScheduleState }
  | { readonly action: "none" }
  | {
      readonly action: "skip";
      readonly state: NightlyScheduleState;
      readonly reason: NightlySkipReason;
      readonly detail?: string;
    }
  | {
      readonly action: "run";
      readonly state: NightlyScheduleState;
      readonly scheduledFor: string;
      readonly previousError?: string;
      readonly notes: readonly string[];
      readonly catchUp?: boolean;
    };

export function planNightlyTick(input: NightlyPlanInput): NightlyPlan {
  if (input.state === undefined) {
    return { action: "initialize", state: initialNightlyState("", input.at, input.now) };
  }
  const dueAt = Date.parse(input.state.nextRunAt);
  if (!Number.isFinite(dueAt)) {
    return {
      action: "initialize",
      state: initialNightlyState(input.state.projectKey, input.at, input.now),
    };
  }
  const nowMs = input.now.getTime();
  const pendingCatchUp = input.state.missedCatchUp;
  if (pendingCatchUp === undefined && nowMs < dueAt) return { action: "none" };

  let state = input.state;
  let scheduledFor = input.state.nextRunAt;
  let catchUp = false;
  if (pendingCatchUp === undefined) {
    const lateBy = nowMs - dueAt;
    if (state.nextRunKind === "nightly" && lateBy > DREAM_NIGHTLY_MISSED_GRACE_MS) {
      state = {
        ...state,
        missedCatchUp: { scheduledFor: state.nextRunAt, recordedAt: input.now.toISOString() },
        skipped: [
          ...state.skipped,
          { at: input.now.toISOString(), scheduledFor: state.nextRunAt, reason: "missed" as const },
        ].slice(-20),
      };
      catchUp = true;
    }
  } else {
    scheduledFor = pendingCatchUp.scheduledFor;
    catchUp = true;
  }

  if (input.busy) {
    return {
      action: "skip",
      state: skipState(state, input.at, input.now, "overlap"),
      reason: "overlap",
    };
  }
  const budget = budgetIssue(input.entryCount, input.inputChars);
  if (budget !== undefined) {
    return {
      action: "skip",
      state: skipState(state, input.at, input.now, "budget", budget),
      reason: "budget",
      detail: budget,
    };
  }
  if (input.entryCount === 0 && input.captureCount === 0) {
    return {
      action: "skip",
      state: skipState(state, input.at, input.now, "empty"),
      reason: "empty",
      detail: "no memory entries or pending captures to process",
    };
  }
  if (
    state.nextRunKind === "nightly" &&
    state.lastSuccessAt !== undefined &&
    state.lastError === undefined &&
    input.unchanged
  ) {
    return {
      action: "skip",
      state: skipState(state, input.at, input.now, "unchanged"),
      reason: "unchanged",
    };
  }
  return {
    action: "run",
    state,
    scheduledFor,
    ...(state.lastError === undefined ? {} : { previousError: state.lastError }),
    // Internal scheduling skip reasons stay out of next-run prompt notes.
    notes: [],
    ...(catchUp ? { catchUp: true } : {}),
  };
}
export type NightlyOutcome =
  | { readonly kind: "success"; readonly reportPath?: string; readonly fingerprint: string }
  | { readonly kind: "failure"; readonly error: string }
  | { readonly kind: "overlap"; readonly detail?: string };

export function applyNightlyOutcome(
  state: NightlyScheduleState,
  at: string,
  now: Date,
  outcome: NightlyOutcome,
): NightlyScheduleState {
  if (outcome.kind === "failure") {
    return {
      ...withoutMissedCatchUp(state),
      lastAttemptAt: now.toISOString(),
      lastError: outcome.error,
      failureCount: state.failureCount + 1,
      nextRunAt: new Date(now.getTime() + nightlyBackoffMs(state.failureCount + 1)).toISOString(),
      nextRunKind: "retry",
    };
  }
  if (outcome.kind === "overlap") {
    return skipState(state, at, now, "overlap", outcome.detail);
  }
  return {
    ...withoutMissedCatchUp(state),
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: now.toISOString(),
    failureCount: 0,
    lastError: undefined,
    nextRunAt: nextNightlyRun(at, now).toISOString(),
    nextRunKind: "nightly",
    lastFingerprint: outcome.fingerprint,
    ...(outcome.reportPath === undefined ? {} : { lastReportPath: outcome.reportPath }),
    skipped: [],
  };
}

export function analyzeDreamInputs(
  libraries: readonly DreamFingerprintLibrary[],
  captures: readonly DreamFingerprintCapture[],
): DreamInputStats {
  const normalizedLibraries = [...libraries]
    .map((library) => ({
      location: library.location,
      entries: [...library.entries]
        .map((entry) => ({
          name: entry.name,
          description: entry.description,
          type: entry.type,
          body: entry.body,
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    }))
    .sort((left, right) => left.location.localeCompare(right.location));
  const normalizedCaptures = [...captures]
    .map((capture) => ({
      id: capture.id,
      text: capture.text ?? "",
      thinking: capture.thinking ?? "",
      tool:
        capture.tool === undefined
          ? undefined
          : {
              name: capture.tool.name,
              outcome: capture.tool.outcome,
              path: capture.tool.path ?? "",
              error: capture.tool.error ?? "",
              target: capture.tool.target ?? "",
            },
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ libraries: normalizedLibraries, captures: normalizedCaptures }))
    .digest("hex");
  let entryCount = 0;
  let inputChars = 0;
  for (const library of normalizedLibraries) {
    entryCount += library.entries.length;
    for (const entry of library.entries) {
      inputChars += entry.name.length + entry.description.length + entry.body.length;
    }
  }
  for (const capture of normalizedCaptures) {
    inputChars += capture.text.length + capture.thinking.length;
    if (capture.tool !== undefined) {
      inputChars +=
        capture.tool.name.length +
        capture.tool.outcome.length +
        capture.tool.path.length +
        capture.tool.error.length +
        capture.tool.target.length;
    }
  }
  return { fingerprint, entryCount, captureCount: normalizedCaptures.length, inputChars };
}

export class NightlyScheduleStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return join(this.dataDir, "dreams", "schedule", `${encodeProjectKey(projectKey)}.json`);
  }

  async load(projectKey: string): Promise<NightlyScheduleState | undefined> {
    return readSidecar(this.pathFor(projectKey), parseNightlyScheduleState);
  }

  async save(projectKey: string, state: NightlyScheduleState): Promise<void> {
    await writeSidecar(this.pathFor(projectKey), state);
  }

  async update(
    projectKey: string,
    updater: (current: NightlyScheduleState | undefined) => NightlyScheduleState,
  ): Promise<NightlyScheduleState> {
    return updateSidecar(this.pathFor(projectKey), parseNightlyScheduleState, updater);
  }
}

export interface NightlyDreamSchedulerOptions {
  readonly store: NightlyScheduleStore;
  readonly getConfig: () => DualMemConfig;
  readonly getContext: () => ExtensionContext | undefined;
  readonly getProject: (
    ctx: ExtensionContext,
  ) => Promise<{ projectKey: string; root: string } | undefined>;
  readonly analyze: (ctx: ExtensionContext, projectKey: string) => Promise<DreamInputStats>;
  readonly canWriteState?: () => boolean;
  readonly rerunStore: DreamRerunRequestStore;
  readonly onTrigger?: () => void;
  readonly now?: () => Date;
  readonly pollMs?: number;
  readonly onError?: (error: unknown) => void;
}

export class NightlyDreamScheduler {
  private readonly options: NightlyDreamSchedulerOptions;
  private timer: ReturnType<typeof setInterval> | undefined;
  private tickPromise: Promise<void> | undefined;
  private lastEnqueuedScheduledFor: string | undefined;

  constructor(options: NightlyDreamSchedulerOptions) {
    this.options = options;
  }

  start(_ctx: ExtensionContext): void {
    this.stop();
    const pollMs = this.options.pollMs ?? DREAM_NIGHTLY_POLL_MS;
    this.timer = setInterval(() => {
      void this.tick().catch((error) => this.options.onError?.(error));
    }, pollMs);
    this.timer.unref?.();
    void this.tick().catch((error) => this.options.onError?.(error));
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.lastEnqueuedScheduledFor = undefined;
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
    const ctx = this.options.getContext();
    if (ctx === undefined) return;
    const config = this.options.getConfig();
    const nightly = config.dream?.nightly;
    if (nightly === undefined || !nightly.enabled) return;
    if (this.options.canWriteState?.() === false) return;
    try {
      const project = await this.options.getProject(ctx);
      if (project === undefined) return;
      const now = this.options.now?.() ?? new Date();
      const state = await this.options.store.load(project.projectKey);
      if (state === undefined) {
        if (this.options.canWriteState?.() === false) return;
        await this.options.store.save(
          project.projectKey,
          initialNightlyState(project.projectKey, nightly.at, now),
        );
        return;
      }
      if (
        this.lastEnqueuedScheduledFor !== undefined &&
        state.nextRunAt !== this.lastEnqueuedScheduledFor
      ) {
        this.lastEnqueuedScheduledFor = undefined;
      }
      if (Date.parse(state.nextRunAt) > now.getTime()) return;
      if (
        this.options.rerunStore !== undefined &&
        this.lastEnqueuedScheduledFor === state.nextRunAt
      ) {
        return;
      }
      const stats = await this.options.analyze(ctx, project.projectKey);
      const unchanged =
        state.lastSuccessAt !== undefined && state.lastFingerprint === stats.fingerprint;
      const plan = planNightlyTick({
        state,
        at: nightly.at,
        now,
        busy: false,
        unchanged,
        entryCount: stats.entryCount,
        captureCount: stats.captureCount,
        inputChars: stats.inputChars,
      });
      if (plan.action === "none") return;
      if (plan.action === "initialize") {
        if (this.options.canWriteState?.() === false) return;
        await this.options.store.save(project.projectKey, plan.state);
        return;
      }
      if (plan.action === "skip") {
        if (this.options.canWriteState?.() === false) return;
        await this.options.store.save(project.projectKey, plan.state);
        return;
      }
      if (plan.state !== state) {
        if (this.options.canWriteState?.() === false) return;
        await this.options.store.save(project.projectKey, plan.state);
      }
      // The coordinator dispatcher owns the run; a changed plan state (missed catch-up) is saved first.
      if (this.lastEnqueuedScheduledFor !== plan.scheduledFor) {
        await this.options.rerunStore.enqueue({
          projectKey: project.projectKey,
          sessionId: sessionIdOf(ctx),
          reason: "nightly",
          mode: "full",
          scheduledFor: plan.scheduledFor,
          ...(this.options.now === undefined ? {} : { now: this.options.now }),
        });
        this.lastEnqueuedScheduledFor = plan.scheduledFor;
      }
      return;
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.options.onTrigger?.();
    }
  }
}
