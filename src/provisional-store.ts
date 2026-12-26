/**
 * Legacy provisional candidate model, signature helpers and read-only readers
 * for the retired `<dataDir>/provisional/<key>/active|archive` files. Dream
 * admission and pending confirmation now write canonical ReviewItem records
 * through ReviewStore; these files are only read by the one-time migration and
 * by read-only surfaces before migration.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { normalizeEntryNameKey } from "./entry-name.js";
import { encodeProjectKey } from "./project-key.js";

export type ProvisionalStatus = "pending" | "refused";

export type ActiveReadResult =
  | { readonly ok: true; readonly candidates: ProvisionalCandidate[] }
  | { readonly ok: false };
export type ProvisionalAction = "upsert" | "delete";

export interface ProvisionalInvalidFile {
  readonly path: string;
  readonly reason: string;
}

export interface ProvisionalDetailedListing {
  readonly candidates: readonly ProvisionalCandidate[];
  readonly invalid: readonly ProvisionalInvalidFile[];
}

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

/** Compatibility alias for the canonical name key (ADR-0095). */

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
    normalizeEntryNameKey(proposal.name),
  ].join("|");
}

/** Stable candidate id derived from project and signature. */
export function provisionalCandidateId(projectKey: string, signature: string): string {
  const digest = createHash("sha256").update(`${projectKey}\n${signature}`, "utf8").digest("hex");
  return `dream-${digest.slice(0, 8)}`;
}

/** Whether a parsed legacy file is a provisional candidate record. */
export function isProvisionalCandidate(value: unknown): value is ProvisionalCandidate {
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

/** Legacy provisional project directory (retired storage layout). */
export function legacyProvisionalDir(dataDir: string, projectKey: string): string {
  return join(dataDir, "provisional", encodeProjectKey(projectKey));
}

export function legacyProvisionalActiveDir(dataDir: string, projectKey: string): string {
  return join(legacyProvisionalDir(dataDir, projectKey), "active");
}

export function legacyProvisionalArchiveDir(dataDir: string, projectKey: string): string {
  return join(legacyProvisionalDir(dataDir, projectKey), "archive");
}

/**
 * Whether a readdir ENOENT means the directory is genuinely absent. Windows
 * reports ENOENT when an ancestor is a regular file, where Linux reports
 * ENOTDIR; walking up the existing ancestors tells the two apart so both
 * platforms treat a broken layout as unreadable instead of empty.
 */
async function isMissingDirectory(dir: string): Promise<boolean> {
  let current = dir;
  for (;;) {
    try {
      const info = await stat(current);
      return info.isDirectory();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    const parent = dirname(current);
    if (parent === current) return true;
    current = parent;
  }
}

function sortCandidates(candidates: readonly ProvisionalCandidate[]): ProvisionalCandidate[] {
  return [...candidates].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
}

/**
 * Read the legacy active pool. A missing directory is an empty pool; a read
 * error returns `{ ok: false }` so callers can keep their last view. Malformed
 * files are ignored, matching the retired store's active read.
 */
export async function readLegacyProvisionalActive(
  dataDir: string,
  projectKey: string,
): Promise<ActiveReadResult> {
  const dir = legacyProvisionalActiveDir(dataDir, projectKey);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if ((code === "ENOENT" || code === "ENOTDIR") && (await isMissingDirectory(dir))) {
      return { ok: true, candidates: [] };
    }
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
      if (isProvisionalCandidate(parsed)) candidates.push(parsed);
    } catch {
      // Corrupt candidate files are ignored; they stay on disk for the doctor.
    }
  }
  return { ok: true, candidates: sortCandidates(candidates) };
}

/**
 * Read-only listing of the legacy active pool with every unreadable or
 * malformed `.json` file reported alongside the readable candidates.
 */
export async function listLegacyProvisionalDetailed(
  dataDir: string,
  projectKey: string,
): Promise<ProvisionalDetailedListing> {
  const dir = legacyProvisionalActiveDir(dataDir, projectKey);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if ((code === "ENOENT" || code === "ENOTDIR") && (await isMissingDirectory(dir))) {
      return { candidates: [], invalid: [] };
    }
    return {
      candidates: [],
      invalid: [{ path: dir, reason: error instanceof Error ? error.message : String(error) }],
    };
  }
  const candidates: ProvisionalCandidate[] = [];
  const invalid: ProvisionalInvalidFile[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      invalid.push({
        path,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      invalid.push({ path, reason: "Invalid JSON" });
      continue;
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      typeof (parsed as Record<string, unknown>).status !== "string"
    ) {
      invalid.push({ path, reason: "Invalid provisional candidate shape" });
      continue;
    }
    if (isProvisionalCandidate(parsed)) candidates.push(parsed);
  }
  return { candidates: sortCandidates(candidates), invalid };
}

/** Legacy active counts; throws when the active directory cannot be read. */
export async function countLegacyProvisional(
  dataDir: string,
  projectKey: string,
): Promise<{ pending: number; refused: number }> {
  const result = await readLegacyProvisionalActive(dataDir, projectKey);
  if (!result.ok) {
    throw new Error(`Provisional candidate pool for ${projectKey} is unreadable.`);
  }
  let pending = 0;
  let refused = 0;
  for (const candidate of result.candidates) {
    if (candidate.status === "pending") pending += 1;
    else refused += 1;
  }
  return { pending, refused };
}
