/**
 * Minimal project-level dream state shared by sessions. Only the coordinator
 * lease holder writes it; a write failure must never block a dream run.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { encodeProjectKey } from "./project-key.js";

export const DREAM_PROJECT_STATE_VERSION = 1 as const;

export type DreamProjectOutcome = "completed" | "failed" | "cancelled" | "interrupted";

export interface DreamProjectCounts {
  readonly total?: number;
  readonly scanned?: number;
  readonly outsideWindow?: number;
  readonly unreadable?: number;
  readonly consumed?: number;
  readonly remaining?: number;
  readonly queued?: number;
  readonly duplicates?: number;
  readonly quarantined?: number;
  readonly skipped?: number;
  readonly refusedCollision?: number;
  readonly pending?: number;
}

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

function parseState(raw: string, projectKey: string): DreamProjectState | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (parsed.version !== DREAM_PROJECT_STATE_VERSION || parsed.projectKey !== projectKey) {
    return undefined;
  }
  const active = isRecord(parsed.active)
    ? (parsed.active as unknown as DreamProjectActiveState)
    : undefined;
  const lastValue = parsed.last;
  let last: DreamProjectLastState | undefined;
  if (isRecord(lastValue)) {
    const outcome = lastValue.outcome;
    if (
      outcome === "completed" ||
      outcome === "failed" ||
      outcome === "cancelled" ||
      outcome === "interrupted"
    ) {
      last = lastValue as unknown as DreamProjectLastState;
    }
  }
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
    return join(this.dataDir, "dreams", "state", `${encodeProjectKey(projectKey)}.json`);
  }

  async load(projectKey: string): Promise<DreamProjectState | undefined> {
    try {
      return parseState(await readFile(this.pathFor(projectKey), "utf8"), projectKey);
    } catch {
      return undefined;
    }
  }

  async updateActive(projectKey: string, active: DreamProjectActiveState): Promise<void> {
    const current = await this.load(projectKey);
    await this.save({
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey,
      active,
      ...(current?.last === undefined ? {} : { last: current.last }),
    });
  }

  async finish(projectKey: string, last: DreamProjectLastState): Promise<void> {
    await this.save({
      version: DREAM_PROJECT_STATE_VERSION,
      projectKey,
      last,
    });
  }

  private async save(state: DreamProjectState): Promise<void> {
    const path = this.pathFor(state.projectKey);
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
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
}

function parseManualRequest(raw: string, projectKey: string): DreamManualRequest | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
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
  return {
    version: DREAM_MANUAL_REQUEST_VERSION,
    projectKey,
    requestId: parsed.requestId,
    requestedAt: parsed.requestedAt,
    sessionId: parsed.sessionId,
    ...(domains === undefined ? {} : { domains }),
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
    return join(this.dataDir, "dreams", "requests", `${encodeProjectKey(projectKey)}.json`);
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
        await rename(path, quarantine);
        await rm(quarantine, { force: true }).catch(() => undefined);
      } catch {
        return false;
      }
    }
    return false;
  }

  async take(projectKey: string): Promise<DreamManualRequest | undefined> {
    const path = this.pathFor(projectKey);
    const claimed = `${path}.claimed-${process.pid}-${randomUUID()}`;
    try {
      await rename(path, claimed);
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
