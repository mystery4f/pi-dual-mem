/**
 * Nightly dream trigger: configuration helpers, persisted schedule state and a
 * coordinator-owned timer. Missed windows are recorded as internal skips and
 * are never queued for a later manual run; without a live session no daemon
 * exists, so the next session start deterministically advances a missed slot.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DualMemConfig } from "./config.js";
import type { DreamRerunRequestStore } from "./dream-activity.js";
import { renameWithRetry, withFileLock } from "./file-lock.js";
import { encodeProjectKey } from "./project-key.js";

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

export type NightlySkipReason = "missed" | "overlap" | "unchanged" | "budget";

export interface NightlySkipRecord {
  readonly at: string;
  readonly scheduledFor: string;
  readonly reason: NightlySkipReason;
  readonly detail?: string;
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
  readonly skipped: readonly NightlySkipRecord[];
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
    ...state,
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
  if (input.now.getTime() < dueAt) return { action: "none" };

  const lateBy = input.now.getTime() - dueAt;
  if (input.state.nextRunKind === "nightly" && lateBy > DREAM_NIGHTLY_MISSED_GRACE_MS) {
    return {
      action: "skip",
      state: skipState(input.state, input.at, input.now, "missed"),
      reason: "missed",
    };
  }
  if (input.busy) {
    return {
      action: "skip",
      state: skipState(input.state, input.at, input.now, "overlap"),
      reason: "overlap",
    };
  }
  const budget = budgetIssue(input.entryCount, input.inputChars);
  if (budget !== undefined) {
    return {
      action: "skip",
      state: skipState(input.state, input.at, input.now, "budget", budget),
      reason: "budget",
      detail: budget,
    };
  }
  if (
    input.state.nextRunKind === "nightly" &&
    input.state.lastSuccessAt !== undefined &&
    input.state.lastError === undefined &&
    input.unchanged
  ) {
    return {
      action: "skip",
      state: skipState(input.state, input.at, input.now, "unchanged"),
      reason: "unchanged",
    };
  }
  return {
    action: "run",
    state: input.state,
    scheduledFor: input.state.nextRunAt,
    ...(input.state.lastError === undefined ? {} : { previousError: input.state.lastError }),
    // Internal scheduling skip reasons stay out of next-run prompt notes.
    notes: [],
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
      ...state,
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
    ...state,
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
  return { fingerprint, entryCount, inputChars };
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
        (parsed as { version?: unknown }).version !== 1 ||
        typeof (parsed as { projectKey?: unknown }).projectKey !== "string" ||
        typeof (parsed as { nextRunAt?: unknown }).nextRunAt !== "string" ||
        ((parsed as { nextRunKind?: unknown }).nextRunKind !== "nightly" &&
          (parsed as { nextRunKind?: unknown }).nextRunKind !== "retry")
      ) {
        return undefined;
      }
      return parsed as NightlyScheduleState;
    } catch {
      return undefined;
    }
  }

  async save(projectKey: string, state: NightlyScheduleState): Promise<void> {
    const path = this.pathFor(projectKey);
    await mkdir(dirname(path), { recursive: true });
    await withFileLock(`${path}.lock`, () => this.writeUnlocked(path, state));
  }

  async update(
    projectKey: string,
    updater: (current: NightlyScheduleState | undefined) => NightlyScheduleState,
  ): Promise<NightlyScheduleState> {
    const path = this.pathFor(projectKey);
    await mkdir(dirname(path), { recursive: true });
    return withFileLock(`${path}.lock`, async () => {
      const current = await this.load(projectKey);
      const next = updater(current);
      await this.writeUnlocked(path, next);
      return next;
    });
  }

  private async writeUnlocked(path: string, state: NightlyScheduleState): Promise<void> {
    const temp = `${path}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
      await renameWithRetry(temp, path);
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }
}

export interface NightlySchedulerRunInput {
  readonly projectKey: string;
  readonly projectRoot: string;
  readonly config: DualMemConfig;
  readonly previousError?: string;
  readonly notes: readonly string[];
}

export interface NightlySchedulerRunResult {
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly reportPath?: string;
  readonly error?: string;
  readonly overlap?: boolean;
}

export interface NightlyDreamSchedulerOptions {
  readonly store: NightlyScheduleStore;
  readonly getConfig: () => DualMemConfig;
  readonly getContext: () => ExtensionContext | undefined;
  readonly getProject: (
    ctx: ExtensionContext,
  ) => Promise<{ projectKey: string; root: string } | undefined>;
  readonly analyze: (ctx: ExtensionContext, projectKey: string) => Promise<DreamInputStats>;
  readonly isBusy: () => boolean;
  readonly canWriteState?: () => boolean;
  readonly run: (
    ctx: ExtensionContext,
    input: NightlySchedulerRunInput,
  ) => Promise<NightlySchedulerRunResult>;
  readonly rerunStore?: DreamRerunRequestStore;
  readonly onTrigger?: () => void;
  readonly now?: () => Date;
  readonly pollMs?: number;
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
      void this.tick();
    }, pollMs);
    this.timer.unref?.();
    void this.tick();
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
        busy: this.options.rerunStore === undefined && this.options.isBusy(),
        unchanged,
        entryCount: stats.entryCount,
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
      if (this.options.rerunStore !== undefined) {
        // The coordinator dispatcher owns the run and both schedule files.
        if (this.lastEnqueuedScheduledFor !== plan.scheduledFor) {
          await this.options.rerunStore.enqueue({
            projectKey: project.projectKey,
            sessionId: sessionIdOf(ctx),
            reason: "nightly",
            scheduledFor: plan.scheduledFor,
            ...(this.options.now === undefined ? {} : { now: this.options.now }),
          });
          this.lastEnqueuedScheduledFor = plan.scheduledFor;
        }
        return;
      }
      const result = await this.options.run(ctx, {
        projectKey: project.projectKey,
        projectRoot: project.root,
        config,
        ...(plan.previousError === undefined ? {} : { previousError: plan.previousError }),
        notes: plan.notes,
      });
      if (result.cancelled === true) return;
      if (result.overlap === true) {
        if (this.options.canWriteState?.() === false) return;
        await this.options.store.save(
          project.projectKey,
          applyNightlyOutcome(plan.state, nightly.at, now, {
            kind: "overlap",
            ...(result.error === undefined ? {} : { detail: result.error }),
          }),
        );
        return;
      }
      if (result.ok) {
        const after = await this.options.analyze(ctx, project.projectKey);
        if (this.options.canWriteState?.() === false) return;
        await this.options.store.save(
          project.projectKey,
          applyNightlyOutcome(plan.state, nightly.at, now, {
            kind: "success",
            fingerprint: after.fingerprint,
            ...(result.reportPath === undefined ? {} : { reportPath: result.reportPath }),
          }),
        );
        return;
      }
      if (this.options.canWriteState?.() === false) return;
      await this.options.store.save(
        project.projectKey,
        applyNightlyOutcome(plan.state, nightly.at, now, {
          kind: "failure",
          error: result.error ?? "nightly dream failed",
        }),
      );
    } finally {
      this.options.onTrigger?.();
    }
  }
}
