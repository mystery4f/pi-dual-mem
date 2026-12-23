/**
 * Shared project activity marker and coalesced rerun trigger requests. Any
 * session updates the activity marker on agent_settled; the project coordinator
 * owns the debounce timer and rerun execution.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWrite, renameWithRetry, withFileLock } from "./file-lock.js";
import { hostScopedName, isSyncConflictName } from "./host-file.js";
import { encodeProjectKey } from "./project-key.js";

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
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseActivity(raw: string, projectKey: string): DreamProjectActivity | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (parsed.version !== DREAM_PROJECT_ACTIVITY_VERSION || parsed.projectKey !== projectKey) {
    return undefined;
  }
  if (
    typeof parsed.revision !== "number" ||
    !Number.isFinite(parsed.revision) ||
    typeof parsed.lastSettleAt !== "string" ||
    typeof parsed.lastSettleSessionId !== "string" ||
    typeof parsed.activityKey !== "string" ||
    typeof parsed.captureCount !== "number" ||
    !Number.isFinite(parsed.captureCount) ||
    typeof parsed.observedAtMs !== "number" ||
    !Number.isFinite(parsed.observedAtMs) ||
    typeof parsed.updatedAt !== "string"
  ) {
    return undefined;
  }
  return parsed as unknown as DreamProjectActivity;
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
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return undefined;
    }
    let latest: DreamProjectActivity | undefined;
    for (const name of names) {
      if (!name.endsWith(".json") || isSyncConflictName(name)) continue;
      let activity: DreamProjectActivity | undefined;
      try {
        activity = parseActivity(await readFile(join(dir, name), "utf8"), projectKey);
      } catch {
        continue;
      }
      if (activity === undefined) continue;
      if (latest === undefined || isNewerActivity(activity, latest)) latest = activity;
    }
    return latest;
  }

  async recordSettled(options: RecordSettledOptions): Promise<DreamProjectActivity> {
    const path = this.pathFor(options.projectKey);
    await mkdir(dirname(path), { recursive: true });
    return withFileLock(`${path}.lock`, async () => {
      const current = await this.load(options.projectKey);
      const now = options.now ?? (() => new Date());
      const settledAt = now().toISOString();
      const next: DreamProjectActivity = {
        version: DREAM_PROJECT_ACTIVITY_VERSION,
        projectKey: options.projectKey,
        revision: (current?.revision ?? 0) + 1,
        lastSettleAt:
          current !== undefined && Date.parse(current.lastSettleAt) > Date.parse(settledAt)
            ? current.lastSettleAt
            : settledAt,
        lastSettleSessionId: options.sessionId,
        activityKey: options.activityKey,
        captureCount: options.captureCount,
        observedAtMs: options.observedAtMs ?? Date.now(),
        updatedAt: settledAt,
      };
      await atomicWrite(path, `${JSON.stringify(next, null, 2)}\n`);
      return next;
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

function parseRerunRequest(raw: string, projectKey: string): DreamRerunRequest | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (
    parsed.version !== DREAM_RERUN_REQUEST_VERSION ||
    parsed.projectKey !== projectKey ||
    typeof parsed.requestId !== "string" ||
    typeof parsed.requestedAt !== "string" ||
    typeof parsed.sessionId !== "string" ||
    !Array.isArray(parsed.reasons)
  ) {
    return undefined;
  }
  const reasons = parsed.reasons.filter(
    (reason): reason is DreamRerunReason => reason === "nightly" || reason === "session-end",
  );
  if (reasons.length !== parsed.reasons.length) return undefined;
  if (parsed.scheduledFor !== undefined && typeof parsed.scheduledFor !== "string")
    return undefined;
  return {
    version: DREAM_RERUN_REQUEST_VERSION,
    projectKey,
    requestId: parsed.requestId,
    requestedAt: parsed.requestedAt,
    sessionId: parsed.sessionId,
    reasons: [...new Set(reasons)],
    ...(parsed.scheduledFor === undefined ? {} : { scheduledFor: parsed.scheduledFor }),
  };
}

export interface EnqueueRerunOptions {
  readonly projectKey: string;
  readonly sessionId: string;
  readonly reason: DreamRerunReason;
  readonly scheduledFor?: string;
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
    try {
      return parseRerunRequest(await readFile(this.pathFor(projectKey), "utf8"), projectKey);
    } catch {
      return undefined;
    }
  }

  async enqueue(options: EnqueueRerunOptions): Promise<DreamRerunRequest> {
    const path = this.pathFor(options.projectKey);
    await mkdir(dirname(path), { recursive: true });
    return withFileLock(`${path}.lock`, async () => {
      const current = await this.load(options.projectKey);
      const reasons = new Set<DreamRerunReason>(current?.reasons ?? []);
      reasons.add(options.reason);
      const next: DreamRerunRequest = {
        version: DREAM_RERUN_REQUEST_VERSION,
        projectKey: options.projectKey,
        requestId: current?.requestId ?? randomUUID(),
        requestedAt: current?.requestedAt ?? (options.now ?? (() => new Date()))().toISOString(),
        sessionId: current?.sessionId ?? options.sessionId,
        reasons: [...reasons].sort(),
        ...(current?.scheduledFor !== undefined
          ? { scheduledFor: current.scheduledFor }
          : options.scheduledFor === undefined
            ? {}
            : { scheduledFor: options.scheduledFor }),
      };
      await atomicWrite(path, `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }

  async restore(request: DreamRerunRequest): Promise<void> {
    const path = this.pathFor(request.projectKey);
    await mkdir(dirname(path), { recursive: true });
    await withFileLock(`${path}.lock`, async () => {
      const current = await this.load(request.projectKey);
      if (current === undefined) {
        await atomicWrite(path, `${JSON.stringify(request, null, 2)}\n`);
        return;
      }
      const merged: DreamRerunRequest = {
        ...current,
        requestedAt:
          Date.parse(request.requestedAt) < Date.parse(current.requestedAt)
            ? request.requestedAt
            : current.requestedAt,
        sessionId: request.sessionId,
        reasons: [...new Set([...request.reasons, ...current.reasons])].sort(),
        ...(request.scheduledFor !== undefined
          ? { scheduledFor: request.scheduledFor }
          : current.scheduledFor === undefined
            ? {}
            : { scheduledFor: current.scheduledFor }),
      };
      await atomicWrite(path, `${JSON.stringify(merged, null, 2)}\n`);
    });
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
        return parseRerunRequest(await readFile(claimed, "utf8"), projectKey);
      } catch {
        return undefined;
      } finally {
        await rm(claimed, { force: true }).catch(() => undefined);
      }
    });
  }
}
