/**
 * Shared project activity marker and coalesced rerun trigger requests. Any
 * session updates the activity marker on agent_settled; the project coordinator
 * owns the debounce timer and rerun execution.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type DreamRunMode, parseDreamRunMode } from "./dream-mode.js";
import { renameWithRetry, withFileLock } from "./file-lock.js";
import { hostScopedName, listHostScopedFiles } from "./host-file.js";
import { encodeProjectKey } from "./project-key.js";
import { readSidecar, readSidecarFamily, updateSidecar } from "./project-sidecar.js";

export const DREAM_PROJECT_ACTIVITY_VERSION = 1 as const;
export const DREAM_RERUN_REQUEST_VERSION = 1 as const;

export interface DreamProjectActivity {
  readonly version: 1;
  readonly projectKey: string;
  readonly revision: number;
  readonly lastSettleAt: string;
  readonly lastSettleSessionId: string;
  readonly activityKey: string;
  readonly captureCount: number;
  /** Real wall-clock milliseconds of the last settle; drives the quiet window. */
  readonly observedAtMs: number;
  readonly updatedAt: string;
}

export interface RecordSettledOptions {
  readonly projectKey: string;
  readonly sessionId: string;
  readonly activityKey: string;
  readonly captureCount: number;
  readonly now?: () => Date;
  readonly observedAtMs?: number;
}

export type DreamRerunReason = "nightly" | "session-end";

export interface DreamRerunRequest {
  readonly version: 1;
  readonly projectKey: string;
  readonly requestId: string;
  readonly requestedAt: string;
  readonly sessionId: string;
  readonly reasons: readonly DreamRerunReason[];
  readonly scheduledFor?: string;
  readonly mode?: DreamRunMode;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseActivity(value: unknown, projectKey: string): DreamProjectActivity | undefined {
  if (!isRecord(value)) return undefined;
  if (value.version !== DREAM_PROJECT_ACTIVITY_VERSION || value.projectKey !== projectKey) {
    return undefined;
  }
  if (
    typeof value.revision !== "number" ||
    !Number.isInteger(value.revision) ||
    value.revision < 0 ||
    typeof value.lastSettleAt !== "string" ||
    typeof value.lastSettleSessionId !== "string" ||
    typeof value.activityKey !== "string" ||
    typeof value.captureCount !== "number" ||
    !Number.isInteger(value.captureCount) ||
    value.captureCount < 0 ||
    typeof value.observedAtMs !== "number" ||
    !Number.isFinite(value.observedAtMs) ||
    value.observedAtMs < 0 ||
    typeof value.updatedAt !== "string"
  ) {
    return undefined;
  }
  return value as unknown as DreamProjectActivity;
}

export function dreamActivitySignature(
  activity: DreamProjectActivity | undefined,
): string | undefined {
  if (activity === undefined) return undefined;
  return [
    activity.revision,
    activity.lastSettleAt,
    activity.lastSettleSessionId,
    activity.activityKey,
    activity.captureCount,
    activity.observedAtMs,
  ].join("|");
}

export class DreamProjectActivityStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return join(
      this.dataDir,
      "dreams",
      "activity",
      hostScopedName(encodeProjectKey(projectKey), ".json"),
    );
  }

  /** Merge all hosts' markers for the project and keep the newest one. */
  async load(projectKey: string): Promise<DreamProjectActivity | undefined> {
    const dir = join(this.dataDir, "dreams", "activity");
    const paths = await listHostScopedFiles(dir, encodeProjectKey(projectKey), ".json");
    return readSidecarFamily(paths, (value) => parseActivity(value, projectKey), isNewerActivity);
  }

  async recordSettled(options: RecordSettledOptions): Promise<DreamProjectActivity> {
    const path = this.pathFor(options.projectKey);
    return updateSidecar(
      path,
      (value) => parseActivity(value, options.projectKey),
      (current) => {
        const now = options.now ?? (() => new Date());
        const settledDate = now();
        const settledAt = settledDate.toISOString();
        const settledAtMs = settledDate.getTime();
        const keepPrevious =
          current !== undefined && Date.parse(current.lastSettleAt) > settledAtMs;
        return {
          version: DREAM_PROJECT_ACTIVITY_VERSION,
          projectKey: options.projectKey,
          revision: (current?.revision ?? 0) + 1,
          lastSettleAt: keepPrevious ? current.lastSettleAt : settledAt,
          lastSettleSessionId: options.sessionId,
          activityKey: options.activityKey,
          captureCount: options.captureCount,
          observedAtMs: keepPrevious ? current.observedAtMs : (options.observedAtMs ?? Date.now()),
          updatedAt: settledAt,
        };
      },
      { read: () => this.load(options.projectKey) },
    );
  }
}

function isNewerActivity(candidate: DreamProjectActivity, current: DreamProjectActivity): boolean {
  const candidateTime = Date.parse(candidate.updatedAt);
  const currentTime = Date.parse(current.updatedAt);
  if (
    Number.isFinite(candidateTime) &&
    Number.isFinite(currentTime) &&
    candidateTime !== currentTime
  ) {
    return candidateTime > currentTime;
  }
  return candidate.observedAtMs > current.observedAtMs;
}

function parseRerunRequest(value: unknown, projectKey: string): DreamRerunRequest | undefined {
  if (!isRecord(value)) return undefined;
  if (
    value.version !== DREAM_RERUN_REQUEST_VERSION ||
    value.projectKey !== projectKey ||
    typeof value.requestId !== "string" ||
    typeof value.requestedAt !== "string" ||
    typeof value.sessionId !== "string" ||
    !Array.isArray(value.reasons)
  ) {
    return undefined;
  }
  const reasons = value.reasons.filter(
    (reason): reason is DreamRerunReason => reason === "nightly" || reason === "session-end",
  );
  if (reasons.length !== value.reasons.length) return undefined;
  if (value.scheduledFor !== undefined && typeof value.scheduledFor !== "string") return undefined;
  const mode = parseDreamRunMode(value.mode);
  if (value.mode !== undefined && mode === undefined) return undefined;
  return {
    version: DREAM_RERUN_REQUEST_VERSION,
    projectKey,
    requestId: value.requestId,
    requestedAt: value.requestedAt,
    sessionId: value.sessionId,
    reasons: [...new Set(reasons)],
    ...(value.scheduledFor === undefined ? {} : { scheduledFor: value.scheduledFor }),
    ...(mode === undefined ? {} : { mode }),
  };
}

function mergedRerunMode(
  reasons: readonly DreamRerunReason[],
  preferred?: DreamRunMode,
): DreamRunMode | undefined {
  if (reasons.includes("nightly")) return "full";
  return preferred ?? (reasons.includes("session-end") ? "light" : undefined);
}

export interface EnqueueRerunOptions {
  readonly projectKey: string;
  readonly sessionId: string;
  readonly reason: DreamRerunReason;
  readonly scheduledFor?: string;
  readonly mode?: DreamRunMode;
  readonly now?: () => Date;
}

/** One coalesced rerun request per project: later triggers merge into it. */
export class DreamRerunRequestStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return join(this.dataDir, "dreams", "rerun", `${encodeProjectKey(projectKey)}.json`);
  }

  async load(projectKey: string): Promise<DreamRerunRequest | undefined> {
    return readSidecar(this.pathFor(projectKey), (value) => parseRerunRequest(value, projectKey));
  }

  async enqueue(options: EnqueueRerunOptions): Promise<DreamRerunRequest> {
    const path = this.pathFor(options.projectKey);
    return updateSidecar(
      path,
      (value) => parseRerunRequest(value, options.projectKey),
      (current) => {
        const reasons = new Set<DreamRerunReason>(current?.reasons ?? []);
        reasons.add(options.reason);
        return {
          version: DREAM_RERUN_REQUEST_VERSION,
          projectKey: options.projectKey,
          requestId: current?.requestId ?? randomUUID(),
          requestedAt: current?.requestedAt ?? (options.now ?? (() => new Date()))().toISOString(),
          sessionId: current?.sessionId ?? options.sessionId,
          reasons: [...reasons].sort(),
          ...(mergedRerunMode([...reasons], options.mode ?? current?.mode) === undefined
            ? {}
            : { mode: mergedRerunMode([...reasons], options.mode ?? current?.mode) }),
          ...(current?.scheduledFor !== undefined
            ? { scheduledFor: current.scheduledFor }
            : options.scheduledFor === undefined
              ? {}
              : { scheduledFor: options.scheduledFor }),
        };
      },
    );
  }

  async restore(request: DreamRerunRequest): Promise<void> {
    const path = this.pathFor(request.projectKey);
    await updateSidecar(
      path,
      (value) => parseRerunRequest(value, request.projectKey),
      (current) => {
        if (current === undefined) return request;
        return {
          ...current,
          requestedAt:
            Date.parse(request.requestedAt) < Date.parse(current.requestedAt)
              ? request.requestedAt
              : current.requestedAt,
          sessionId: request.sessionId,
          reasons: [...new Set([...request.reasons, ...current.reasons])].sort(),
          ...(mergedRerunMode(
            [...new Set([...request.reasons, ...current.reasons])],
            request.mode ?? current.mode,
          ) === undefined
            ? {}
            : {
                mode: mergedRerunMode(
                  [...new Set([...request.reasons, ...current.reasons])],
                  request.mode ?? current.mode,
                ),
              }),
          ...(request.scheduledFor !== undefined
            ? { scheduledFor: request.scheduledFor }
            : current.scheduledFor === undefined
              ? {}
              : { scheduledFor: current.scheduledFor }),
        };
      },
    );
  }

  async take(projectKey: string): Promise<DreamRerunRequest | undefined> {
    const path = this.pathFor(projectKey);
    await mkdir(dirname(path), { recursive: true });
    return withFileLock(`${path}.lock`, async () => {
      const claimed = `${path}.claimed-${process.pid}-${randomUUID()}`;
      try {
        await renameWithRetry(path, claimed);
      } catch {
        return undefined;
      }
      try {
        return await readSidecar(claimed, (value) => parseRerunRequest(value, projectKey));
      } finally {
        await rm(claimed, { force: true }).catch(() => undefined);
      }
    });
  }
}
