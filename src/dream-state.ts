/**
 * Minimal project-level dream state shared by sessions. Only the coordinator
 * lease holder writes it; a write failure must never block a dream run.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type DreamRunMode, parseDreamRunMode } from "./dream-mode.js";
import type { DreamProgress, DreamProgressCounts, DreamProgressStage } from "./dream-run.js";
import { renameWithRetry } from "./file-lock.js";
import { encodeProjectKey, projectPath } from "./project-key.js";
import { readSidecar, updateSidecar, writeSidecar } from "./project-sidecar.js";

export const DREAM_PROJECT_STATE_VERSION = 1 as const;

/** How long an active heartbeat stays fresh when readers judge shared state. */
export const DREAM_PROJECT_STATE_TTL_MS = 60_000;

export type DreamProjectOutcome = "completed" | "failed" | "cancelled" | "interrupted";

export interface DreamProjectCounts extends DreamProgressCounts {}

export interface DreamProjectActiveState extends DreamProjectCounts {
  readonly runId: string;
  readonly sessionId: string;
  readonly pid: number;
  readonly hostname: string;
  readonly startedAt: string;
  readonly heartbeatAt: string;
  readonly stage?: string;
  readonly model?: string;
  readonly project?: string;
  readonly domains?: readonly string[];
  readonly error?: string;
  readonly reportPath?: string;
}

export interface DreamProjectLastState extends DreamProjectCounts {
  readonly outcome: DreamProjectOutcome;
  readonly finishedAt: string;
  readonly model?: string;
  readonly project?: string;
  readonly domains?: readonly string[];
  readonly error?: string;
  readonly reportPath?: string;
}

export interface DreamProjectState {
  readonly version: 1;
  readonly projectKey: string;
  readonly active?: DreamProjectActiveState;
  readonly last?: DreamProjectLastState;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface ActiveDreamSessionOptions {
  readonly now?: number | Date;
  readonly ttlMs?: number;
  readonly excludeSessionId?: string;
}

export interface ActiveDreamSessionState {
  readonly active?: {
    readonly sessionId: string;
    readonly heartbeatAt: string;
  };
}

/** Session id of another fresh active dream run, when one is running outside this session. */
export function activeDreamSession(
  state: ActiveDreamSessionState | undefined,
  options: ActiveDreamSessionOptions = {},
): string | undefined {
  const active = state?.active;
  if (active === undefined || active.sessionId === "") return undefined;
  if (options.excludeSessionId !== undefined && active.sessionId === options.excludeSessionId)
    return undefined;
  const now = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now());
  const heartbeat = Date.parse(active.heartbeatAt);
  if (
    !Number.isFinite(heartbeat) ||
    heartbeat + (options.ttlMs ?? DREAM_PROJECT_STATE_TTL_MS) < now
  )
    return undefined;
  return active.sessionId;
}

export interface DreamProjectProgressOptions {
  readonly now?: number | Date;
  readonly ttlMs?: number;
}

export const DREAM_PROGRESS_STAGES: Record<DreamProgressStage, true> = {
  scanning: true,
  "asking-model": true,
  validating: true,
  queuing: true,
  saving: true,
};

export const DREAM_PROGRESS_COUNT_FIELDS = [
  "total",
  "scanned",
  "outsideWindow",
  "unreadable",
  "consumed",
  "remaining",
  "queued",
  "duplicates",
  "quarantined",
  "skipped",
  "refusedCollision",
  "attempt",
  "attempts",
] as const satisfies readonly (keyof DreamProgress)[];

export const DREAM_PROGRESS_TEXT_FIELDS = [
  "outcome",
  "stage",
  "model",
  "project",
  "error",
  "reportPath",
  "finishedAt",
] as const satisfies readonly (keyof DreamProgress)[];

export type DreamProgressCountField = (typeof DREAM_PROGRESS_COUNT_FIELDS)[number];

function isDreamProgressStage(value: unknown): value is DreamProgressStage {
  return typeof value === "string" && Object.hasOwn(DREAM_PROGRESS_STAGES, value);
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function progressCountFields(counts: DreamProjectCounts): Record<string, number> {
  const fields: Record<string, number> = {};
  for (const field of DREAM_PROGRESS_COUNT_FIELDS) {
    const value = counts[field];
    if (typeof value === "number" && Number.isFinite(value)) fields[field] = value;
  }
  return fields;
}

/**
 * Project shared project state into the progress shape used by widgets and
 * dream-view. A stale active heartbeat becomes interrupted/unknown rather than
 * staying running forever.
 */
export function projectStateProgress(
  state: DreamProjectState | undefined,
  options: DreamProjectProgressOptions = {},
): DreamProgress | undefined {
  if (state === undefined) return undefined;
  const nowMs = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now());
  const ttlMs = options.ttlMs ?? DREAM_PROJECT_STATE_TTL_MS;
  const active = state.active;
  if (active !== undefined) {
    const stage = isDreamProgressStage(active.stage) ? active.stage : undefined;
    const model = stringField(active.model);
    const project = stringField(active.project) ?? state.projectKey;
    const error = stringField(active.error);
    const reportPath = stringField(active.reportPath);
    const counts = progressCountFields(active);
    const heartbeat = Date.parse(active.heartbeatAt);
    const fresh = Number.isFinite(heartbeat) && heartbeat + ttlMs >= nowMs;
    if (fresh) {
      return {
        outcome: "running",
        ...(stage === undefined ? {} : { stage }),
        ...(model === undefined ? {} : { model }),
        project,
        ...(error === undefined ? {} : { error }),
        ...(reportPath === undefined ? {} : { reportPath }),
        ...counts,
      };
    }
    return {
      outcome: "interrupted",
      finishedAt: active.heartbeatAt,
      ...(stage === undefined ? {} : { stage }),
      ...(model === undefined ? {} : { model }),
      project,
      error: error ?? "Dream heartbeat expired; the outcome is unknown.",
      ...(reportPath === undefined ? {} : { reportPath }),
      ...counts,
    };
  }
  const last = state.last;
  if (last === undefined) return undefined;
  const model = stringField(last.model);
  const project = stringField(last.project) ?? state.projectKey;
  const error = stringField(last.error);
  const reportPath = stringField(last.reportPath);
  return {
    outcome: last.outcome,
    finishedAt: last.finishedAt,
    ...(model === undefined ? {} : { model }),
    project,
    ...(error === undefined ? {} : { error }),
    ...(reportPath === undefined ? {} : { reportPath }),
    ...progressCountFields(last),
  };
}

function isActiveState(value: unknown): value is DreamProjectActiveState {
  if (!isRecord(value)) return false;
  return (
    typeof value.runId === "string" &&
    typeof value.sessionId === "string" &&
    typeof value.pid === "number" &&
    Number.isFinite(value.pid) &&
    typeof value.hostname === "string" &&
    typeof value.startedAt === "string" &&
    typeof value.heartbeatAt === "string"
  );
}

function isLastState(value: unknown): value is DreamProjectLastState {
  if (!isRecord(value)) return false;
  const outcome = value.outcome;
  return (
    (outcome === "completed" ||
      outcome === "failed" ||
      outcome === "cancelled" ||
      outcome === "interrupted") &&
    typeof value.finishedAt === "string"
  );
}

function parseState(value: unknown, projectKey: string): DreamProjectState | undefined {
  if (!isRecord(value)) return undefined;
  if (value.version !== DREAM_PROJECT_STATE_VERSION || value.projectKey !== projectKey) {
    return undefined;
  }
  const active = isActiveState(value.active) ? value.active : undefined;
  const last = isLastState(value.last) ? value.last : undefined;
  return {
    version: DREAM_PROJECT_STATE_VERSION,
    projectKey,
    ...(active === undefined ? {} : { active }),
    ...(last === undefined ? {} : { last }),
  };
}

export class DreamProjectStateStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return this.pathForEncoded(encodeProjectKey(projectKey));
  }

  private pathForEncoded(encodedProjectKey: string): string {
    return projectPath(this.dataDir, ["dreams", "state"], encodedProjectKey);
  }
  /** Directory holding every project's shared state file. */
  stateDir(): string {
    return join(this.dataDir, "dreams", "state");
  }

  async load(projectKey: string): Promise<DreamProjectState | undefined> {
    return readSidecar(this.pathFor(projectKey), (value) => parseState(value, projectKey));
  }

  /** Load state by its encoded file name when the caller only knows the bucket directory. */
  async loadEncoded(encodedProjectKey: string): Promise<DreamProjectState | undefined> {
    return readSidecar(this.pathForEncoded(encodedProjectKey), (value) => {
      if (!isRecord(value) || typeof value.projectKey !== "string") return undefined;
      if (encodeProjectKey(value.projectKey) !== encodedProjectKey) return undefined;
      return parseState(value, value.projectKey);
    });
  }

  async updateActive(
    projectKey: string,
    active: DreamProjectActiveState,
  ): Promise<DreamProjectState> {
    return updateSidecar(
      this.pathFor(projectKey),
      (value) => parseState(value, projectKey),
      (current) => ({
        version: DREAM_PROJECT_STATE_VERSION,
        projectKey,
        active,
        ...(current?.last === undefined ? {} : { last: current.last }),
      }),
    );
  }

  async finish(
    projectKey: string,
    last: DreamProjectLastState,
    runId?: string,
  ): Promise<DreamProjectState> {
    const state: DreamProjectState = {
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey,
      last,
    };
    return updateSidecar(
      this.pathFor(projectKey),
      (value) => parseState(value, projectKey),
      (current) => {
        if (
          runId !== undefined &&
          current?.active !== undefined &&
          current.active.runId !== runId
        ) {
          return current;
        }
        return state;
      },
    );
  }
  /**
   * Persist a stale active run as an interrupted last record. Fresh or absent
   * active state is returned untouched without a write.
   */
  async settleStale(
    projectKey: string,
    options: DreamProjectProgressOptions = {},
  ): Promise<DreamProjectState | undefined> {
    const current = await this.load(projectKey);
    const active = current?.active;
    if (current === undefined || active === undefined) return current;
    const nowMs = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now());
    const ttlMs = options.ttlMs ?? DREAM_PROJECT_STATE_TTL_MS;
    const heartbeat = Date.parse(active.heartbeatAt);
    if (Number.isFinite(heartbeat) && heartbeat + ttlMs >= nowMs) return current;
    const model = stringField(active.model);
    const project = stringField(active.project);
    const domains =
      Array.isArray(active.domains) && active.domains.every((entry) => typeof entry === "string")
        ? active.domains
        : undefined;
    const error = stringField(active.error);
    const reportPath = stringField(active.reportPath);
    const last: DreamProjectLastState = {
      outcome: "interrupted",
      finishedAt: new Date(nowMs).toISOString(),
      ...(model === undefined ? {} : { model }),
      ...(project === undefined ? {} : { project }),
      ...(domains === undefined ? {} : { domains }),
      ...progressCountFields(active),
      error: error ?? "Dream heartbeat expired; the outcome is unknown.",
      ...(reportPath === undefined ? {} : { reportPath }),
    };
    const state: DreamProjectState = {
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey,
      last,
    };
    await writeSidecar(this.pathFor(projectKey), state);
    return state;
  }
}

export const DREAM_MANUAL_REQUEST_VERSION = 1 as const;

export interface DreamManualRequest {
  readonly version: 1;
  readonly projectKey: string;
  readonly requestId: string;
  readonly requestedAt: string;
  readonly sessionId: string;
  readonly domains?: readonly string[];
  readonly previousError?: string;
  readonly request?: string;
  readonly mode?: DreamRunMode;
}

function parseManualRequestValue(
  parsed: unknown,
  projectKey: string,
): DreamManualRequest | undefined {
  if (!isRecord(parsed)) return undefined;
  if (
    parsed.version !== DREAM_MANUAL_REQUEST_VERSION ||
    parsed.projectKey !== projectKey ||
    typeof parsed.requestId !== "string" ||
    typeof parsed.requestedAt !== "string" ||
    typeof parsed.sessionId !== "string"
  ) {
    return undefined;
  }
  const domains =
    Array.isArray(parsed.domains) && parsed.domains.every((entry) => typeof entry === "string")
      ? (parsed.domains as readonly string[])
      : undefined;
  if (parsed.domains !== undefined && domains === undefined) return undefined;
  const previousError = typeof parsed.previousError === "string" ? parsed.previousError : undefined;
  if (parsed.previousError !== undefined && previousError === undefined) return undefined;
  const request = typeof parsed.request === "string" ? parsed.request : undefined;
  if (parsed.request !== undefined && request === undefined) return undefined;
  const mode = parseDreamRunMode(parsed.mode);
  if (parsed.mode !== undefined && mode === undefined) return undefined;
  return {
    version: DREAM_MANUAL_REQUEST_VERSION,
    projectKey,
    requestId: parsed.requestId,
    requestedAt: parsed.requestedAt,
    sessionId: parsed.sessionId,
    ...(domains === undefined ? {} : { domains }),
    ...(previousError === undefined ? {} : { previousError }),
    ...(request === undefined ? {} : { request }),
    ...(mode === undefined ? {} : { mode }),
  };
}

function parseManualRequest(raw: string, projectKey: string): DreamManualRequest | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return parseManualRequestValue(parsed, projectKey);
}

function mergeDomains(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
): readonly string[] | undefined {
  if (first === undefined && second === undefined) return undefined;
  const merged = [...new Set([...(first ?? []), ...(second ?? [])])];
  return merged.length === 0 ? undefined : merged;
}

/** Merge two queued manual requests; the newer requestedAt wins conflicting fields. */
export function mergeManualRequest(
  current: DreamManualRequest | undefined,
  incoming: DreamManualRequest,
): DreamManualRequest {
  if (current === undefined) return incoming;
  const currentTime = Date.parse(current.requestedAt);
  const incomingTime = Date.parse(incoming.requestedAt);
  const incomingIsNewer =
    Number.isFinite(incomingTime) && (!Number.isFinite(currentTime) || incomingTime >= currentTime);
  const winner = incomingIsNewer ? incoming : current;
  const loser = incomingIsNewer ? current : incoming;
  const domains = mergeDomains(loser.domains, winner.domains);
  const previousError = winner.previousError ?? loser.previousError;
  const request = winner.request ?? loser.request;
  const mode = winner.mode ?? loser.mode;
  return {
    version: DREAM_MANUAL_REQUEST_VERSION,
    projectKey: current.projectKey,
    requestId: winner.requestId,
    requestedAt: winner.requestedAt,
    sessionId: winner.sessionId,
    ...(domains === undefined ? {} : { domains }),
    ...(previousError === undefined ? {} : { previousError }),
    ...(request === undefined ? {} : { request }),
    ...(mode === undefined ? {} : { mode }),
  };
}

/** Coalesced manual dream requests; one outstanding request per project. */
export class DreamManualRequestStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return projectPath(this.dataDir, ["dreams", "requests"], encodeProjectKey(projectKey));
  }

  async load(projectKey: string): Promise<DreamManualRequest | undefined> {
    try {
      return parseManualRequest(await readFile(this.pathFor(projectKey), "utf8"), projectKey);
    } catch {
      return undefined;
    }
  }

  async enqueue(options: {
    readonly projectKey: string;
    readonly sessionId: string;
    readonly domains?: readonly string[];
    readonly previousError?: string;
    readonly request?: string;
    readonly mode?: DreamRunMode;
    readonly now?: () => Date;
  }): Promise<boolean> {
    const path = this.pathFor(options.projectKey);
    await mkdir(dirname(path), { recursive: true });
    const request: DreamManualRequest = {
      version: DREAM_MANUAL_REQUEST_VERSION,
      projectKey: options.projectKey,
      requestId: randomUUID(),
      requestedAt: (options.now ?? (() => new Date()))().toISOString(),
      sessionId: options.sessionId,
      ...(options.domains === undefined ? {} : { domains: options.domains }),
      ...(options.previousError === undefined ? {} : { previousError: options.previousError }),
      ...(options.request === undefined ? {} : { request: options.request }),
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    };
    const payload = `${JSON.stringify(request, null, 2)}\n`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const temp = `${path}.tmp-${process.pid}-${randomUUID()}`;
      try {
        await writeFile(temp, payload, "utf8");
        await link(temp, path);
        await rm(temp, { force: true }).catch(() => undefined);
        return true;
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
      }
      const existing = await readFile(path, "utf8").catch(() => undefined);
      if (
        existing !== undefined &&
        parseManualRequest(existing, options.projectKey) !== undefined
      ) {
        return false;
      }
      const quarantine = `${path}.invalid-${process.pid}-${randomUUID()}`;
      try {
        await renameWithRetry(path, quarantine);
        await rm(quarantine, { force: true }).catch(() => undefined);
      } catch {
        return false;
      }
    }
    return false;
  }

  async restore(request: DreamManualRequest): Promise<DreamManualRequest> {
    const path = this.pathFor(request.projectKey);
    return updateSidecar(
      path,
      (value) => parseManualRequestValue(value, request.projectKey),
      (current) => (current === undefined ? request : mergeManualRequest(current, request)),
    );
  }

  async merge(options: {
    readonly projectKey: string;
    readonly sessionId: string;
    readonly domains?: readonly string[];
    readonly previousError?: string;
    readonly request?: string;
    readonly mode?: DreamRunMode;
    readonly now?: () => Date;
  }): Promise<void> {
    const incoming: DreamManualRequest = {
      version: DREAM_MANUAL_REQUEST_VERSION,
      projectKey: options.projectKey,
      requestId: randomUUID(),
      requestedAt: (options.now ?? (() => new Date()))().toISOString(),
      sessionId: options.sessionId,
      ...(options.domains === undefined ? {} : { domains: options.domains }),
      ...(options.previousError === undefined ? {} : { previousError: options.previousError }),
      ...(options.request === undefined ? {} : { request: options.request }),
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    };
    const path = this.pathFor(options.projectKey);
    await updateSidecar(
      path,
      (value) => parseManualRequestValue(value, options.projectKey),
      (current) => mergeManualRequest(current, incoming),
    );
  }

  /** Atomically merge a new request into an existing one, or create it. */
  async mergeOrEnqueue(options: {
    readonly projectKey: string;
    readonly sessionId: string;
    readonly domains?: readonly string[];
    readonly previousError?: string;
    readonly request?: string;
    readonly mode?: DreamRunMode;
    readonly now?: () => Date;
  }): Promise<DreamManualRequest> {
    const incoming: DreamManualRequest = {
      version: DREAM_MANUAL_REQUEST_VERSION,
      projectKey: options.projectKey,
      requestId: randomUUID(),
      requestedAt: (options.now ?? (() => new Date()))().toISOString(),
      sessionId: options.sessionId,
      ...(options.domains === undefined ? {} : { domains: options.domains }),
      ...(options.previousError === undefined ? {} : { previousError: options.previousError }),
      ...(options.request === undefined ? {} : { request: options.request }),
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    };
    const path = this.pathFor(options.projectKey);
    return updateSidecar(
      path,
      (value) => parseManualRequestValue(value, options.projectKey),
      (current) => (current === undefined ? incoming : mergeManualRequest(current, incoming)),
    );
  }

  /** Atomically claim the outstanding manual request for dispatch. */
  async claim(projectKey: string): Promise<DreamManualRequest | undefined> {
    return this.take(projectKey);
  }
  async take(projectKey: string): Promise<DreamManualRequest | undefined> {
    const path = this.pathFor(projectKey);
    const claimed = `${path}.claimed-${process.pid}-${randomUUID()}`;
    try {
      await renameWithRetry(path, claimed);
    } catch {
      return undefined;
    }
    try {
      const raw = await readFile(claimed, "utf8");
      return parseManualRequest(raw, projectKey);
    } catch {
      return undefined;
    } finally {
      await rm(claimed, { force: true }).catch(() => undefined);
    }
  }
}
