/**
 * Persistent per-project T1 candidate pool for dream proposals. Active
 * candidates live as JSON files until confirmed (moved to `archive/`) or
 * rejected (status `refused` stays active as a persistent verdict).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodeProjectKey } from "./project-key.js";

export type ProvisionalStatus = "pending" | "refused";

export type ActiveReadResult =
  | { readonly ok: true; readonly candidates: ProvisionalCandidate[] }
  | { readonly ok: false };
export type ProvisionalAction = "upsert" | "delete";

export interface ProvisionalCandidate {
  readonly id: string;
  readonly projectKey: string;
  readonly action: ProvisionalAction;
  readonly scope: "global" | "domain" | "profile";
  readonly domain?: string;
  readonly category?: string;
  readonly name: string;
  readonly description: string;
  readonly content?: string;
  readonly reason?: string;
  readonly status: ProvisionalStatus;
  readonly source: "dream";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly scan?: {
    readonly total: number;
    readonly scanned: number;
    readonly outsideWindow: number;
  };
}

export type ProvisionalCandidateProposal = Omit<
  ProvisionalCandidate,
  "id" | "projectKey" | "status" | "source" | "createdAt" | "updatedAt"
>;

/** Normalize a candidate name for signature comparisons (NFKC, lowercase, collapsed spaces). */
export function normalizeCandidateName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Signature: action + scope + domain + normalized name. */
export function candidateSignature(proposal: {
  readonly action: ProvisionalAction;
  readonly scope: string;
  readonly domain?: string;
  readonly name: string;
}): string {
  return [
    proposal.action,
    proposal.scope,
    proposal.domain ?? "",
    normalizeCandidateName(proposal.name),
  ].join("|");
}

/** Stable candidate id derived from project and signature. */
export function provisionalCandidateId(projectKey: string, signature: string): string {
  const digest = createHash("sha256").update(`${projectKey}\n${signature}`, "utf8").digest("hex");
  return `dream-${digest.slice(0, 8)}`;
}

const CANDIDATE_LOCK_TIMEOUT_MS = 5_000;
const CANDIDATE_LOCK_STALE_MS = 30_000;
const CANDIDATE_LOCK_RETRY_MS = 10;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isCandidate(value: unknown): value is ProvisionalCandidate {
  if (value === null || typeof value !== "object") return false;
  const shape = value as Record<string, unknown>;
  return (
    typeof shape.id === "string" &&
    typeof shape.projectKey === "string" &&
    (shape.action === "upsert" || shape.action === "delete") &&
    (shape.scope === "global" || shape.scope === "domain" || shape.scope === "profile") &&
    typeof shape.name === "string" &&
    typeof shape.description === "string" &&
    (shape.status === "pending" || shape.status === "refused") &&
    typeof shape.createdAt === "string" &&
    typeof shape.updatedAt === "string"
  );
}

export class ProvisionalStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  dirFor(projectKey: string): string {
    return join(this.dataDir, "provisional", encodeProjectKey(projectKey));
  }

  activeDir(projectKey: string): string {
    return join(this.dirFor(projectKey), "active");
  }

  archiveDir(projectKey: string): string {
    return join(this.dirFor(projectKey), "archive");
  }

  private pathFor(projectKey: string, id: string): string {
    return join(this.activeDir(projectKey), `${id}.json`);
  }

  private lockPathFor(projectKey: string, id: string): string {
    return `${this.pathFor(projectKey, id)}.lock`;
  }

  private async clearStaleCandidateLock(lockPath: string): Promise<boolean> {
    try {
      const before = await readFile(lockPath, "utf8");
      const info = await stat(lockPath);
      if (Date.now() - info.mtimeMs <= CANDIDATE_LOCK_STALE_MS) return false;
      const quarantine = `${lockPath}.stale-${randomUUID()}`;
      await rename(lockPath, quarantine);
      const moved = await readFile(quarantine, "utf8").catch(() => undefined);
      if (moved !== undefined && moved !== before) {
        await rename(quarantine, lockPath).catch(() => undefined);
        return false;
      }
      await rm(quarantine, { force: true });
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }

  private async acquireCandidateLock(
    projectKey: string,
    id: string,
  ): Promise<{ lockPath: string; token: string }> {
    await mkdir(this.activeDir(projectKey), { recursive: true });
    const lockPath = this.lockPathFor(projectKey, id);
    const token = randomUUID();
    const payload = `${JSON.stringify({ token, pid: process.pid, createdAt: new Date().toISOString() })}\n`;
    const deadline = Date.now() + CANDIDATE_LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        await writeFile(lockPath, payload, { encoding: "utf8", flag: "wx" });
        return { lockPath, token };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (await this.clearStaleCandidateLock(lockPath)) continue;
        if (Date.now() >= deadline)
          throw new Error(`Provisional candidate ${id} is busy; try again.`);
        await delay(CANDIDATE_LOCK_RETRY_MS);
      }
    }
  }

  private async releaseCandidateLock(lockPath: string, token: string): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(await readFile(lockPath, "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        (parsed as { token?: unknown }).token === token
      ) {
        await rm(lockPath, { force: true });
      }
    } catch {
      // The lock was already removed or replaced.
    }
  }

  private async withCandidateLock<T>(
    projectKey: string,
    id: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const { lockPath, token } = await this.acquireCandidateLock(projectKey, id);
    try {
      return await work();
    } finally {
      await this.releaseCandidateLock(lockPath, token);
    }
  }

  /**
   * Run a pending-candidate transaction under the per-candidate lock. The handler
   * performs the memory write; archiving happens while the lock is still held.
   */
  async withPendingCandidate<T>(
    projectKey: string,
    id: string,
    handler: (
      candidate: ProvisionalCandidate,
    ) => Promise<{ readonly value: T; readonly archive: boolean }>,
  ): Promise<
    { readonly ok: true; readonly value: T } | { readonly ok: false; readonly stale: true }
  > {
    return this.withCandidateLock(projectKey, id, async () => {
      const candidate = await this.get(projectKey, id);
      if (candidate === undefined || candidate.status !== "pending")
        return { ok: false as const, stale: true as const };
      const outcome = await handler(candidate);
      if (outcome.archive) await this.archiveUnlocked(projectKey, id);
      return { ok: true as const, value: outcome.value };
    });
  }

  /**
   * Read the authoritative active pool. A missing directory is an empty pool;
   * a read error returns `{ ok: false }` so callers can keep their last view.
   */
  async readActive(projectKey: string): Promise<ActiveReadResult> {
    const dir = this.activeDir(projectKey);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, candidates: [] };
      return { ok: false };
    }
    const candidates: ProvisionalCandidate[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      let raw: string;
      try {
        raw = await readFile(join(dir, name), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        return { ok: false };
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isCandidate(parsed)) candidates.push(parsed);
      } catch {
        // Corrupt candidate files are ignored; they stay on disk for manual repair.
      }
    }
    candidates.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
    return { ok: true, candidates };
  }

  async listActive(projectKey: string): Promise<ProvisionalCandidate[]> {
    const result = await this.readActive(projectKey);
    return result.ok ? result.candidates : [];
  }

  async get(projectKey: string, id: string): Promise<ProvisionalCandidate | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.pathFor(projectKey, id), "utf8"));
      return isCandidate(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeCandidate(candidate: ProvisionalCandidate): Promise<void> {
    const dir = this.activeDir(candidate.projectKey);
    await mkdir(dir, { recursive: true });
    const path = this.pathFor(candidate.projectKey, candidate.id);
    const temp = `${path}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(temp, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
    await rename(temp, path);
  }

  /** Insert or update an active candidate; returns the stored record. */
  async save(
    projectKey: string,
    proposal: ProvisionalCandidateProposal,
    scan?: ProvisionalCandidate["scan"],
  ): Promise<ProvisionalCandidate> {
    const signature = candidateSignature(proposal);
    const id = provisionalCandidateId(projectKey, signature);
    return this.withCandidateLock(projectKey, id, async () => {
      const existing = await this.get(projectKey, id);
      const now = new Date().toISOString();
      const candidate: ProvisionalCandidate = {
        id,
        projectKey,
        action: proposal.action,
        scope: proposal.scope,
        ...(proposal.domain === undefined ? {} : { domain: proposal.domain }),
        ...(proposal.category === undefined ? {} : { category: proposal.category }),
        name: proposal.name,
        description: proposal.description,
        ...(proposal.content === undefined ? {} : { content: proposal.content }),
        ...(proposal.reason === undefined ? {} : { reason: proposal.reason }),
        status: existing?.status ?? "pending",
        source: "dream",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(scan === undefined ? {} : { scan }),
      };
      await this.writeCandidate(candidate);
      return candidate;
    });
  }
  async markRefused(projectKey: string, id: string): Promise<ProvisionalCandidate | undefined> {
    return this.withCandidateLock(projectKey, id, async () => {
      const existing = await this.get(projectKey, id);
      if (existing === undefined || existing.status !== "pending") return undefined;
      const updated: ProvisionalCandidate = {
        ...existing,
        status: "refused",
        updatedAt: new Date().toISOString(),
      };
      await this.writeCandidate(updated);
      return updated;
    });
  }

  private async archiveUnlocked(projectKey: string, id: string): Promise<boolean> {
    const source = this.pathFor(projectKey, id);
    const dir = this.archiveDir(projectKey);
    const target = join(dir, `${id}.json`);
    await mkdir(dir, { recursive: true });
    try {
      await rename(source, target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  /** Move an active candidate into `archive/` after a successful confirm. */
  async archive(projectKey: string, id: string): Promise<boolean> {
    return this.withCandidateLock(projectKey, id, () => this.archiveUnlocked(projectKey, id));
  }
  async removeActive(projectKey: string, id: string): Promise<void> {
    await this.withCandidateLock(projectKey, id, async () => {
      await rm(this.pathFor(projectKey, id), { force: true });
    });
  }

  async summaries(projectKey: string, limit: number): Promise<ProvisionalCandidate[]> {
    const active = await this.listActive(projectKey);
    return [...active]
      .sort(
        (left, right) =>
          right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
      )
      .slice(0, limit);
  }

  async counts(projectKey: string): Promise<{ pending: number; refused: number }> {
    const result = await this.readActive(projectKey);
    if (!result.ok) throw new Error(`Provisional candidate pool for ${projectKey} is unreadable.`);
    let pending = 0;
    let refused = 0;
    for (const candidate of result.candidates) {
      if (candidate.status === "pending") pending += 1;
      else refused += 1;
    }
    return { pending, refused };
  }
}
