/**
 * Shared project activity marker and coalesced rerun trigger requests. Any
 * session updates the activity marker on agent_settled; the project coordinator
 * owns the debounce timer and rerun execution.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type DreamRunMode, parseDreamRunMode } from "./dream-mode.js";
import { hostScopedName, listHostScopedFiles } from "./host-file.js";
import { encodeProjectKey } from "./project-key.js";
import { ProjectSidecarStore, readSidecarFamily, updateSidecar } from "./project-sidecar.js";
import { DreamTriggerRequestStore, type TriggerRequestAdapter } from "./trigger-request-store.js";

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

export class DreamProjectActivityStore extends ProjectSidecarStore<DreamProjectActivity> {
  constructor(dataDir: string) {
    super(dataDir, ["dreams", "activity"], parseActivity);
  }

  protected override fileName(encodedProjectKey: string): string {
    return hostScopedName(encodedProjectKey, ".json");
  }

  /** Merge all hosts' markers for the project and keep the newest one. */
  override async load(projectKey: string): Promise<DreamProjectActivity | undefined> {
    const dir = join(this.dataDir, "dreams", "activity");
    const paths = await listHostScopedFiles(dir, encodeProjectKey(projectKey), ".json");
    return readSidecarFamily(paths, (value) => parseActivity(value, projectKey), isNewerActivity);
  }

  /**
   * Activity reads merge every host, so an update must see the family before
   * writing its own file; the single-path base update would ignore other hosts.
   */
  override async update(
    projectKey: string,
    updater: (current: DreamProjectActivity | undefined) => DreamProjectActivity,
  ): Promise<DreamProjectActivity> {
    return updateSidecar(
      this.pathFor(projectKey),
      (value) => parseActivity(value, projectKey),
      updater,
      { read: () => this.load(projectKey) },
    );
  }

  async recordSettled(options: RecordSettledOptions): Promise<DreamProjectActivity> {
    return this.update(options.projectKey, (current) => {
      const now = options.now ?? (() => new Date());
      const settledDate = now();
      const settledAt = settledDate.toISOString();
      const settledAtMs = settledDate.getTime();
      const keepPrevious = current !== undefined && Date.parse(current.lastSettleAt) > settledAtMs;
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
    });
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
function mergeRerunRequest(
  current: DreamRerunRequest | undefined,
  incoming: DreamRerunRequest,
): DreamRerunRequest {
  if (current === undefined) return incoming;
  const reasons = [...new Set([...incoming.reasons, ...current.reasons])].sort();
  const mode = mergedRerunMode(reasons, incoming.mode ?? current.mode);
  return {
    ...current,
    requestedAt:
      Date.parse(incoming.requestedAt) < Date.parse(current.requestedAt)
        ? incoming.requestedAt
        : current.requestedAt,
    sessionId: incoming.sessionId,
    reasons,
    ...(mode === undefined ? {} : { mode }),
    ...(incoming.scheduledFor !== undefined
      ? { scheduledFor: incoming.scheduledFor }
      : current.scheduledFor === undefined
        ? {}
        : { scheduledFor: current.scheduledFor }),
  };
}

const rerunRequestAdapter: TriggerRequestAdapter<DreamRerunRequest> = {
  parse: parseRerunRequest,
  merge: mergeRerunRequest,
  pathFor: (dataDir, projectKey) =>
    join(dataDir, "dreams", "rerun", `${encodeProjectKey(projectKey)}.json`),
};

/** One coalesced rerun request per project: later triggers merge into it. */
export class DreamRerunRequestStore extends DreamTriggerRequestStore<DreamRerunRequest> {
  constructor(dataDir: string) {
    super(dataDir, rerunRequestAdapter);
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
}
