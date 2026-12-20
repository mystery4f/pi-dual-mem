/**
 * Persistent per-project T0 capture buffer. Each record is one JSON file under
 * `<dataDir>/captures/<encodedProjectKey>/records/`; consumed records move to
 * `archive/`. The store is shared by capture hooks and the manual dream cycle.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomBytes, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { join, sep } from "node:path";
import { DEFAULT_CANDIDATE_SUMMARY_WINDOW, DEFAULT_CAPTURE_WINDOW } from "./config.js";
import {
  encodeProjectKey,
  type ProjectKeyOptions,
  resolveProjectIdentity,
  resolveProjectKey,
} from "./project-key.js";
import { redactSecrets, sanitizeCaptureText } from "./quarantine.js";

export const CAPTURE_WINDOW = DEFAULT_CAPTURE_WINDOW;
export const CANDIDATE_SUMMARY_WINDOW = DEFAULT_CANDIDATE_SUMMARY_WINDOW;
export const CAPTURE_TOOL_TARGET_LIMIT = 240;
export const CAPTURE_MAX_ACTIVE_PER_PROJECT = 10_000;
export const CAPTURE_DEDUPE_WINDOW_MS = 10_000;
export const CAPTURE_LOCK_STALE_MS = 600_000;
export const CAPTURE_LOCK_HEARTBEAT_MS = 30_000;

export interface DreamLockOptions {
  readonly heartbeatMs?: number;
}

export type DreamLockResult =
  | {
      readonly ok: true;
      verify(): Promise<boolean>;
      release(): Promise<void>;
    }
  | { readonly ok: false; readonly message: string; readonly contended?: boolean };

/** Maximum recent active records shown by `/dual-mem captures`. */
export const CAPTURES_VIEW_LIMIT = 20;

export type CaptureInspectResult =
  | {
      readonly ok: true;
      readonly active: number;
      readonly archive: number;
      readonly outsideWindow: number;
      readonly window: number;
      readonly records: readonly CaptureRecord[];
    }
  | { readonly ok: false; readonly message: string; readonly path?: string };

export interface CaptureClearSkippedFile {
  readonly directory: "records" | "archive";
  readonly name: string;
  readonly reason:
    | "non-json"
    | "not-regular-file"
    | "invalid-record"
    | "other-project"
    | "unreadable"
    | "remove-failed";
}

export type CaptureClearResult =
  | {
      readonly ok: true;
      readonly removed: readonly string[];
      readonly removedArchive: readonly string[];
      readonly skipped: readonly CaptureClearSkippedFile[];
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly path?: string;
      readonly removed?: { readonly active: number; readonly archive: number };
    };
type PathSegmentCheck =
  | { readonly ok: true; readonly exists: boolean }
  | { readonly ok: false; readonly message: string; readonly path: string };

interface CaptureResolvedPaths {
  readonly captureRoot: string;
  readonly projectDir: string;
  readonly recordsDir: string;
  readonly archiveDir: string;
  readonly recordsExists: boolean;
  readonly archiveExists: boolean;
}

type CapturePathsResult =
  | { readonly ok: true; readonly paths: CaptureResolvedPaths }
  | { readonly ok: false; readonly message: string; readonly path?: string };

/** Options for clearing capture records under the project dream lock. */
export interface CaptureClearOptions {
  /** Also clear archived capture records; default clears active records only. */
  readonly archive?: boolean;
  /** Session id recorded in the dream lock while clearing. */
  readonly sessionId: string;
  /** Optional abort signal checked between file operations. */
  readonly signal?: AbortSignal;
  /** Override the dream-lock heartbeat interval for tests. */
  readonly heartbeatMs?: number;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isInsideRoot(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate.startsWith(prefix);
}

function validateProjectKeySegment(projectKey: string): string | undefined {
  if (projectKey.length === 0) return "Project key is empty.";
  if (projectKey.includes("\0")) return "Project key contains a NUL byte.";
  if (projectKey === "." || projectKey === "..") {
    return "Project key is not a safe capture directory name.";
  }
  const encoded = encodeProjectKey(projectKey);
  if (
    encoded.length === 0 ||
    encoded === "." ||
    encoded === ".." ||
    encoded.includes("/") ||
    encoded.includes("\\") ||
    encoded.includes("\0")
  ) {
    return "Project key does not encode to a single safe capture directory name.";
  }
  return undefined;
}
function lockTokenFrom(raw: string): string | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object") return undefined;
    const token = (parsed as Record<string, unknown>).token;
    return typeof token === "string" ? token : undefined;
  } catch {
    return undefined;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error("Capture read aborted.");
    error.name = "AbortError";
    throw error;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
/**
 * One tool observation. New records carry `path` and/or `error`; `target` is the
 * pre-ADR-0034 field and stays readable on legacy records only.
 */
export interface CaptureTool {
  readonly name: string;
  readonly outcome: "ok" | "failed";
  readonly path?: string;
  readonly error?: string;
  readonly target?: string;
}

export interface CaptureRecord {
  readonly v: 1;
  readonly id: string;
  readonly projectKey: string;
  readonly root: string;
  readonly cwd: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly kind: "user" | "tool" | "assistant";
  readonly text?: string;
  readonly thinking?: string;
  readonly tool?: CaptureTool;
}

export interface CaptureProject {
  readonly projectKey: string;
  readonly root: string;
  readonly cwd: string;
}

export type CaptureAppendInput =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "tool"; readonly tool: CaptureTool }
  | {
      readonly kind: "assistant";
      readonly text?: string;
      readonly thinking?: string;
    };

export type CaptureAppendResult =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly reason: "empty" | "duplicate" | "injection" | "limit" | "error";
      readonly rule?: string;
      readonly message?: string;
    };

const identityCache = new Map<string, Promise<{ root: string; derivedKey: string }>>();

/** Resolve the active project bucket for a cwd with config overrides. */
export async function resolveCaptureProject(
  cwd: string,
  options: ProjectKeyOptions = {},
): Promise<CaptureProject> {
  let pending = identityCache.get(cwd);
  if (pending === undefined) {
    pending = resolveProjectIdentity(cwd).then((identity) => ({
      root: identity.root,
      derivedKey: identity.key,
    }));
    identityCache.set(cwd, pending);
  }
  const identity = await pending;
  return {
    projectKey: resolveProjectKey(identity.derivedKey, options),
    root: identity.root,
    cwd,
  };
}

/** Clear cached git identities; tests and cwd switches use this. */
export function clearCaptureProjectCache(): void {
  identityCache.clear();
}

function timestampId(): string {
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  return `${stamp}-${randomBytes(4).toString("hex")}`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Explicit path keys, in priority order; every other argument key is ignored. */
const TOOL_PATH_KEYS = ["file_path", "path", "notebook_path", "filePath"] as const;

export const CAPTURE_TOOL_ERROR_LIMIT = 400;

/** Single-line, secret-redacted text capped at `limit` characters (ellipsis included). */
function boundedOneLine(value: string, limit: number): string {
  const redacted = oneLine(redactSecrets(value));
  return redacted.length > limit ? `${redacted.slice(0, limit - 3)}...` : redacted;
}

/** Sanitize an optional tool field the same way as paths: one redacted line, capped. */
function sanitizeToolField(value: string | undefined, limit: number): string | undefined {
  if (value === undefined) return undefined;
  const sanitized = boundedOneLine(value, limit);
  return sanitized === "" ? undefined : sanitized;
}

/**
 * Extract the first non-empty explicit path from tool args, trimmed to one
 * redacted line capped at the 240-character tool limit. Commands, patterns,
 * queries, URLs and other argument values are never returned.
 */
export function captureToolPath(args: unknown): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of TOOL_PATH_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      const path = boundedOneLine(value, CAPTURE_TOOL_TARGET_LIMIT);
      if (path !== "") return path;
    }
  }
  return undefined;
}

/**
 * Read a legacy tool target from tool args (pre-ADR-0034 records). Kept so old
 * callers and tests still describe the historical shape; new capture never
 * writes it.
 */
export function captureToolTarget(args: unknown): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of [
    ...TOOL_PATH_KEYS,
    "command",
    "pattern",
    "query",
    "url",
    "uri",
    "target",
    "name",
  ]) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      return boundedOneLine(value, CAPTURE_TOOL_TARGET_LIMIT);
    }
  }
  return undefined;
}

/** Best-effort one-line error excerpt from a failed tool result, capped at 400 characters. */
export function captureToolError(result: unknown): string | undefined {
  const text = toolResultText(result);
  if (text === undefined) return undefined;
  const excerpt = boundedOneLine(text, CAPTURE_TOOL_ERROR_LIMIT);
  return excerpt === "" ? undefined : excerpt;
}

/** Join the text content of a tool result; images and structured details are ignored. */
function toolResultText(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  if (result === null || typeof result !== "object") return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (block === null || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    if (entry.type === "text" && typeof entry.text === "string") parts.push(entry.text);
  }
  if (parts.length === 0) return undefined;
  return parts.join("\n");
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCaptureTool(value: unknown): value is CaptureTool {
  if (!isPlainObject(value)) return false;
  if (!isNonEmptyString(value.name)) return false;
  if (value.outcome !== "ok" && value.outcome !== "failed") return false;
  if (value.path !== undefined && typeof value.path !== "string") return false;
  if (value.error !== undefined && typeof value.error !== "string") return false;
  if (value.target !== undefined && typeof value.target !== "string") return false;
  return true;
}

function isCaptureRecord(value: unknown): value is CaptureRecord {
  if (!isPlainObject(value)) return false;
  if (value.v !== 1) return false;
  if (
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.projectKey) ||
    !isNonEmptyString(value.root) ||
    !isNonEmptyString(value.cwd) ||
    !isNonEmptyString(value.sessionId) ||
    !isNonEmptyString(value.createdAt)
  ) {
    return false;
  }
  if (value.text !== undefined && typeof value.text !== "string") return false;
  if (value.thinking !== undefined && typeof value.thinking !== "string") return false;
  if (value.tool !== undefined && !isCaptureTool(value.tool)) return false;
  if (value.kind === "user") return typeof value.text === "string";
  if (value.kind === "tool") return value.tool !== undefined;
  if (value.kind === "assistant") {
    return typeof value.text === "string" || typeof value.thinking === "string";
  }
  return false;
}

function compareRecords(left: CaptureRecord, right: CaptureRecord): number {
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

export class CaptureStore {
  private dataDir: string;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly recent = new Map<string, number>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  dirFor(projectKey: string): string {
    return join(this.dataDir, "captures", encodeProjectKey(projectKey));
  }

  recordsDir(projectKey: string): string {
    return join(this.dirFor(projectKey), "records");
  }

  archiveDir(projectKey: string): string {
    return join(this.dirFor(projectKey), "archive");
  }

  lockPath(projectKey: string): string {
    return join(this.dirFor(projectKey), "dream.lock");
  }

  append(
    project: CaptureProject,
    sessionId: string,
    input: CaptureAppendInput,
  ): Promise<CaptureAppendResult> {
    const key = `${project.projectKey}:${sessionId}`;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.writeRecord(project, sessionId, input));
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    return next;
  }

  private dedupe(sessionId: string, key: string): boolean {
    const now = Date.now();
    const full = `${sessionId}\n${key}`;
    const previous = this.recent.get(full);
    this.recent.set(full, now);
    if (this.recent.size > 512) {
      for (const [entry, at] of this.recent) {
        if (now - at > CAPTURE_DEDUPE_WINDOW_MS) this.recent.delete(entry);
      }
    }
    return previous !== undefined && now - previous <= CAPTURE_DEDUPE_WINDOW_MS;
  }

  private async writeRecord(
    project: CaptureProject,
    sessionId: string,
    input: CaptureAppendInput,
  ): Promise<CaptureAppendResult> {
    let record: CaptureRecord;
    if (input.kind === "user") {
      const raw = input.text.trim();
      if (raw === "") return { ok: false, reason: "empty" };
      const sanitized = sanitizeCaptureText(raw);
      if (!sanitized.ok) return { ok: false, reason: "injection", rule: sanitized.rule };
      const text = sanitized.text.trim();
      if (text === "") return { ok: false, reason: "empty" };
      if (this.dedupe(sessionId, `user\n${text}`)) return { ok: false, reason: "duplicate" };
      record = this.base(project, sessionId, "user");
      record = { ...record, text };
    } else if (input.kind === "assistant") {
      let text: string | undefined;
      let thinking: string | undefined;
      if (input.text !== undefined) {
        const sanitized = sanitizeCaptureText(input.text);
        if (!sanitized.ok) return { ok: false, reason: "injection", rule: sanitized.rule };
        const trimmed = sanitized.text.trim();
        if (trimmed !== "") text = trimmed;
      }
      if (input.thinking !== undefined) {
        const sanitized = sanitizeCaptureText(input.thinking);
        if (!sanitized.ok) return { ok: false, reason: "injection", rule: sanitized.rule };
        const trimmed = sanitized.text.trim();
        if (trimmed !== "") thinking = trimmed;
      }
      if (text === undefined && thinking === undefined) return { ok: false, reason: "empty" };
      if (this.dedupe(sessionId, `assistant\n${text ?? ""}\n${thinking ?? ""}`)) {
        return { ok: false, reason: "duplicate" };
      }
      record = {
        ...this.base(project, sessionId, "assistant"),
        ...(text === undefined ? {} : { text }),
        ...(thinking === undefined ? {} : { thinking }),
      };
    } else {
      const toolName = oneLine(input.tool.name);
      if (toolName === "") return { ok: false, reason: "empty" };
      const path = sanitizeToolField(input.tool.path, CAPTURE_TOOL_TARGET_LIMIT);
      const error = sanitizeToolField(input.tool.error, CAPTURE_TOOL_ERROR_LIMIT);
      // Legacy `target` is accepted on append for compatibility but never
      // written beside the new fields.
      const legacyTarget =
        path === undefined && error === undefined
          ? sanitizeToolField(input.tool.target, CAPTURE_TOOL_TARGET_LIMIT)
          : undefined;
      const key = `tool\n${toolName}\n${input.tool.outcome}\n${path ?? ""}\n${error ?? ""}\n${legacyTarget ?? ""}`;
      if (this.dedupe(sessionId, key)) return { ok: false, reason: "duplicate" };
      record = {
        ...this.base(project, sessionId, "tool"),
        tool: {
          name: toolName,
          outcome: input.tool.outcome,
          ...(path === undefined ? {} : { path }),
          ...(error === undefined ? {} : { error }),
          ...(legacyTarget === undefined ? {} : { target: legacyTarget }),
        },
      };
    }

    const recordsDir = this.recordsDir(project.projectKey);
    try {
      await mkdir(recordsDir, { recursive: true });
      const existing = await readdir(recordsDir);
      if (
        existing.filter((name) => name.endsWith(".json")).length >= CAPTURE_MAX_ACTIVE_PER_PROJECT
      ) {
        return { ok: false, reason: "limit" };
      }
      const path = join(recordsDir, `${record.id}.json`);
      const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
      await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
      await rename(temp, path);
      return { ok: true, id: record.id };
    } catch (error) {
      return {
        ok: false,
        reason: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private base(
    project: CaptureProject,
    sessionId: string,
    kind: CaptureRecord["kind"],
  ): CaptureRecord {
    return {
      v: 1,
      id: timestampId(),
      projectKey: project.projectKey,
      root: project.root,
      cwd: project.cwd,
      sessionId,
      createdAt: new Date().toISOString(),
      kind,
    };
  }

  async readActive(
    projectKey: string,
    signal?: AbortSignal,
  ): Promise<{ records: CaptureRecord[]; unreadable: number }> {
    return this.readDir(this.recordsDir(projectKey), signal);
  }

  private async readDir(
    dir: string,
    signal?: AbortSignal,
  ): Promise<{ records: CaptureRecord[]; unreadable: number }> {
    throwIfAborted(signal);
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (isAbortError(error)) throw error;
      return { records: [], unreadable: 0 };
    }
    throwIfAborted(signal);
    const records: CaptureRecord[] = [];
    let unreadable = 0;
    for (const name of names) {
      throwIfAborted(signal);
      if (!name.endsWith(".json")) continue;
      try {
        const parsed: unknown = JSON.parse(await readFile(join(dir, name), "utf8"));
        throwIfAborted(signal);
        if (isCaptureRecord(parsed)) records.push(parsed);
        else unreadable += 1;
      } catch (error) {
        if (isAbortError(error)) throw error;
        unreadable += 1;
      }
    }
    records.sort(compareRecords);
    return { records, unreadable };
  }

  /** Complete history: archive records plus active records, deduped by id, chronological. */
  async readHistory(
    projectKey: string,
    signal?: AbortSignal,
  ): Promise<{ records: CaptureRecord[]; unreadable: number }> {
    const active = await this.readActive(projectKey, signal);
    const archived = await this.readDir(this.archiveDir(projectKey), signal);
    throwIfAborted(signal);
    const byId = new Map<string, CaptureRecord>();
    for (const record of active.records) byId.set(record.id, record);
    for (const record of archived.records) byId.set(record.id, record);
    const records = [...byId.values()].sort(compareRecords);
    return { records, unreadable: active.unreadable + archived.unreadable };
  }

  /** Latest window active records as the consumable scan window; defaults to CAPTURE_WINDOW. */
  async scanSnapshot(
    projectKey: string,
    signal?: AbortSignal,
    window: number = CAPTURE_WINDOW,
  ): Promise<{
    total: number;
    outsideWindow: number;
    unreadable: number;
    records: CaptureRecord[];
  }> {
    const active = await this.readActive(projectKey, signal);
    throwIfAborted(signal);
    const total = active.records.length;
    const records = total > window ? active.records.slice(-window) : active.records;
    return {
      total,
      outsideWindow: Math.max(0, total - records.length),
      unreadable: active.unreadable,
      records,
    };
  }

  async counts(
    projectKey: string,
    window: number = CAPTURE_WINDOW,
  ): Promise<{ active: number; outsideWindow: number }> {
    const active = await this.readActive(projectKey);
    return {
      active: active.records.length,
      outsideWindow: Math.max(0, active.records.length - window),
    };
  }

  private async checkDirectorySegment(
    path: string,
    allowedRoot: string,
    label: string,
  ): Promise<PathSegmentCheck> {
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, exists: false };
      return {
        ok: false,
        message: `Capture ${label} is unreadable: ${path} (${errorText(error)}).`,
        path,
      };
    }
    if (info.isSymbolicLink()) {
      return {
        ok: false,
        message: `Capture ${label} is a symbolic link; refusing to follow it: ${path}.`,
        path,
      };
    }
    if (!info.isDirectory()) {
      return { ok: false, message: `Capture ${label} is not a directory: ${path}.`, path };
    }
    let resolved: string;
    try {
      resolved = await realpath(path);
    } catch (error) {
      return {
        ok: false,
        message: `Capture ${label} is unreadable: ${path} (${errorText(error)}).`,
        path,
      };
    }
    if (!isInsideRoot(allowedRoot, resolved)) {
      return {
        ok: false,
        message: `Capture ${label} resolves outside the capture root: ${path}.`,
        path,
      };
    }
    return { ok: true, exists: true };
  }

  private async resolveCapturePaths(projectKey: string): Promise<CapturePathsResult> {
    const keyProblem = validateProjectKeySegment(projectKey);
    if (keyProblem !== undefined) {
      return { ok: false, message: `Refusing capture path: ${keyProblem}` };
    }
    let dataInfo: Awaited<ReturnType<typeof stat>>;
    try {
      dataInfo = await stat(this.dataDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {
          ok: false,
          message: `Memory data directory was not found: ${this.dataDir}. Check dataDir in your pi-dual-mem config.`,
          path: this.dataDir,
        };
      }
      return {
        ok: false,
        message: `Memory data directory is unreadable: ${this.dataDir} (${errorText(error)}). Check permissions or dataDir in your pi-dual-mem config.`,
        path: this.dataDir,
      };
    }
    if (!dataInfo.isDirectory()) {
      return {
        ok: false,
        message: `Memory data directory is not a directory: ${this.dataDir}. Check dataDir in your pi-dual-mem config.`,
        path: this.dataDir,
      };
    }
    let dataReal: string;
    try {
      dataReal = await realpath(this.dataDir);
    } catch (error) {
      return {
        ok: false,
        message: `Memory data directory is unreadable: ${this.dataDir} (${errorText(error)}). Check permissions.`,
        path: this.dataDir,
      };
    }
    const captureRoot = join(dataReal, "captures");
    const encodedKey = encodeProjectKey(projectKey);
    const projectDir = join(captureRoot, encodedKey);
    const recordsDir = join(projectDir, "records");
    const archiveDir = join(projectDir, "archive");
    const rootCheck = await this.checkDirectorySegment(captureRoot, dataReal, "captures root");
    if (!rootCheck.ok) return rootCheck;
    if (!rootCheck.exists) {
      return {
        ok: true,
        paths: {
          captureRoot,
          projectDir,
          recordsDir,
          archiveDir,
          recordsExists: false,
          archiveExists: false,
        },
      };
    }
    const projectCheck = await this.checkDirectorySegment(
      projectDir,
      captureRoot,
      "project directory",
    );
    if (!projectCheck.ok) return projectCheck;
    if (!projectCheck.exists) {
      return {
        ok: true,
        paths: {
          captureRoot,
          projectDir,
          recordsDir,
          archiveDir,
          recordsExists: false,
          archiveExists: false,
        },
      };
    }
    const recordsCheck = await this.checkDirectorySegment(
      recordsDir,
      captureRoot,
      "records directory",
    );
    if (!recordsCheck.ok) return recordsCheck;
    const archiveCheck = await this.checkDirectorySegment(
      archiveDir,
      captureRoot,
      "archive directory",
    );
    if (!archiveCheck.ok) return archiveCheck;
    return {
      ok: true,
      paths: {
        captureRoot,
        projectDir,
        recordsDir,
        archiveDir,
        recordsExists: recordsCheck.exists,
        archiveExists: archiveCheck.exists,
      },
    };
  }

  private async readRecordsStrict(
    dir: string,
    projectKey: string,
    signal?: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly records: CaptureRecord[] }
    | { readonly ok: false; readonly message: string; readonly path: string }
  > {
    throwIfAborted(signal);
    let names: string[];
    try {
      names = (await readdir(dir)).sort();
    } catch (error) {
      if (isAbortError(error)) throw error;
      return {
        ok: false,
        message: `Capture records directory is unreadable: ${dir} (${errorText(error)}).`,
        path: dir,
      };
    }
    const records: CaptureRecord[] = [];
    for (const name of names) {
      throwIfAborted(signal);
      if (!name.endsWith(".json")) continue;
      const file = join(dir, name);
      let info: Awaited<ReturnType<typeof lstat>>;
      try {
        info = await lstat(file);
      } catch (error) {
        if (isAbortError(error)) throw error;
        return {
          ok: false,
          message: `Capture record is unreadable: ${file} (${errorText(error)}).`,
          path: file,
        };
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        return { ok: false, message: `Capture record is not a regular file: ${file}.`, path: file };
      }
      let raw: string;
      try {
        raw = await readFile(file, "utf8");
      } catch (error) {
        if (isAbortError(error)) throw error;
        return {
          ok: false,
          message: `Capture record is unreadable: ${file} (${errorText(error)}).`,
          path: file,
        };
      }
      throwIfAborted(signal);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        return {
          ok: false,
          message: `Capture record is corrupted: ${file} (${errorText(error)}).`,
          path: file,
        };
      }
      if (!isCaptureRecord(parsed)) {
        return { ok: false, message: `Capture record is invalid: ${file}.`, path: file };
      }
      if (parsed.projectKey !== projectKey) {
        return {
          ok: false,
          message: `Capture record belongs to another project: ${file}.`,
          path: file,
        };
      }
      records.push(parsed);
    }
    records.sort(compareRecords);
    return { ok: true, records };
  }

  /** Read-only capture view: strict, fail-closed and bounded. Never writes files. */
  async inspect(
    projectKey: string,
    options: { readonly window?: number; readonly signal?: AbortSignal } = {},
  ): Promise<CaptureInspectResult> {
    const window = Math.max(1, Math.floor(options.window ?? CAPTURE_WINDOW));
    const resolved = await this.resolveCapturePaths(projectKey);
    if (!resolved.ok) return resolved;
    const { paths } = resolved;
    const active = paths.recordsExists
      ? await this.readRecordsStrict(paths.recordsDir, projectKey, options.signal)
      : { ok: true as const, records: [] as CaptureRecord[] };
    if (!active.ok) return active;
    const archived = paths.archiveExists
      ? await this.readRecordsStrict(paths.archiveDir, projectKey, options.signal)
      : { ok: true as const, records: [] as CaptureRecord[] };
    if (!archived.ok) return archived;
    const activeCount = active.records.length;
    return {
      ok: true,
      active: activeCount,
      archive: archived.records.length,
      outsideWindow: Math.max(0, activeCount - window),
      window,
      records: active.records.slice(-CAPTURES_VIEW_LIMIT),
    };
  }

  private async planClearDirectory(
    dir: string,
    directory: "records" | "archive",
    projectKey: string,
    signal?: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly files: string[]; readonly skipped: CaptureClearSkippedFile[] }
    | { readonly ok: false; readonly message: string; readonly path: string }
  > {
    throwIfAborted(signal);
    let names: string[];
    try {
      names = (await readdir(dir)).sort();
    } catch (error) {
      if (isAbortError(error)) throw error;
      return {
        ok: false,
        message: `Capture ${directory} directory is unreadable: ${dir} (${errorText(error)}).`,
        path: dir,
      };
    }
    const files: string[] = [];
    const skipped: CaptureClearSkippedFile[] = [];
    for (const name of names) {
      throwIfAborted(signal);
      if (!name.endsWith(".json")) {
        skipped.push({ directory, name, reason: "non-json" });
        continue;
      }
      const file = join(dir, name);
      let info: Awaited<ReturnType<typeof lstat>>;
      try {
        info = await lstat(file);
      } catch (error) {
        if (isAbortError(error)) throw error;
        skipped.push({ directory, name, reason: "unreadable" });
        continue;
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        skipped.push({ directory, name, reason: "not-regular-file" });
        continue;
      }
      let raw: string;
      try {
        raw = await readFile(file, "utf8");
      } catch (error) {
        if (isAbortError(error)) throw error;
        skipped.push({ directory, name, reason: "unreadable" });
        continue;
      }
      throwIfAborted(signal);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        skipped.push({ directory, name, reason: "invalid-record" });
        continue;
      }
      if (!isCaptureRecord(parsed)) {
        skipped.push({ directory, name, reason: "invalid-record" });
        continue;
      }
      if (parsed.projectKey !== projectKey) {
        skipped.push({ directory, name, reason: "other-project" });
        continue;
      }
      files.push(name);
    }
    return { ok: true, files, skipped };
  }

  /**
   * Clear this project's active capture records (and archive when requested)
   * under the project dream lock. Only validated .json capture records are
   * removed; other files are skipped and reported.
   */
  async clear(projectKey: string, options: CaptureClearOptions): Promise<CaptureClearResult> {
    throwIfAborted(options.signal);
    const resolved = await this.resolveCapturePaths(projectKey);
    if (!resolved.ok) return resolved;
    const { paths } = resolved;
    const anyTarget = paths.recordsExists || (options.archive === true && paths.archiveExists);
    if (!anyTarget) return { ok: true, removed: [], removedArchive: [], skipped: [] };
    let lock: Extract<DreamLockResult, { readonly ok: true }>;
    try {
      const acquired = await this.acquireDreamLock(
        projectKey,
        options.sessionId,
        options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs },
      );
      if (!acquired.ok) {
        return {
          ok: false,
          message: `${acquired.message} Nothing was deleted.`,
          ...(acquired.contended === true ? { path: this.lockPath(projectKey) } : {}),
        };
      }
      lock = acquired;
    } catch (error) {
      return {
        ok: false,
        message: `Cannot acquire dream lock: ${errorText(error)}. Nothing was deleted.`,
        path: this.lockPath(projectKey),
      };
    }
    try {
      throwIfAborted(options.signal);
      const after = await this.resolveCapturePaths(projectKey);
      if (!after.ok) return after;
      const afterPaths = after.paths;
      const targets: Array<{
        readonly directory: "records" | "archive";
        readonly dir: string;
        readonly exists: boolean;
      }> = [
        {
          directory: "records",
          dir: afterPaths.recordsDir,
          exists: afterPaths.recordsExists,
        },
      ];
      if (options.archive === true) {
        targets.push({
          directory: "archive",
          dir: afterPaths.archiveDir,
          exists: afterPaths.archiveExists,
        });
      }
      const candidates: Array<{
        readonly directory: "records" | "archive";
        readonly file: string;
        readonly name: string;
      }> = [];
      const skipped: CaptureClearSkippedFile[] = [];
      for (const target of targets) {
        if (!target.exists) continue;
        const planned = await this.planClearDirectory(
          target.dir,
          target.directory,
          projectKey,
          options.signal,
        );
        if (!planned.ok) {
          return {
            ok: false,
            message: `${planned.message} Nothing was deleted.`,
            path: planned.path,
          };
        }
        for (const name of planned.files) {
          candidates.push({
            directory: target.directory,
            file: join(target.dir, name),
            name,
          });
        }
        skipped.push(...planned.skipped);
      }
      if (!(await lock.verify())) {
        return {
          ok: false,
          message: "Dream lock was lost before deletion. Nothing was deleted.",
          path: this.lockPath(projectKey),
        };
      }
      const removed: string[] = [];
      const removedArchive: string[] = [];
      for (const candidate of candidates) {
        throwIfAborted(options.signal);
        if (!(await lock.verify())) {
          return {
            ok: false,
            message: `Dream lock was lost during clear after removing ${removed.length + removedArchive.length} record(s); remaining captures were kept.`,
            path: this.lockPath(projectKey),
            removed: { active: removed.length, archive: removedArchive.length },
          };
        }
        try {
          await rm(candidate.file);
        } catch (error) {
          if (isAbortError(error)) throw error;
          skipped.push({
            directory: candidate.directory,
            name: candidate.name,
            reason: "remove-failed",
          });
          continue;
        }
        if (candidate.directory === "records") removed.push(candidate.name);
        else removedArchive.push(candidate.name);
      }
      return { ok: true, removed, removedArchive, skipped };
    } finally {
      await lock.release();
    }
  }

  async archive(
    projectKey: string,
    ids: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ moved: string[]; failed: string[] }> {
    throwIfAborted(signal);
    const recordsDir = this.recordsDir(projectKey);
    const archiveDir = this.archiveDir(projectKey);
    const moved: string[] = [];
    const failed: string[] = [];
    await mkdir(archiveDir, { recursive: true }).catch(() => undefined);
    for (const id of ids) {
      throwIfAborted(signal);
      const source = join(recordsDir, `${id}.json`);
      const target = join(archiveDir, `${id}.json`);
      try {
        await rename(source, target);
        moved.push(id);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          try {
            await stat(target);
            moved.push(id);
          } catch {
            failed.push(id);
          }
        } else {
          failed.push(id);
        }
      }
    }
    return { moved, failed };
  }

  private async reclaimStaleDreamLock(path: string): Promise<boolean> {
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(path);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (Date.now() - info.mtimeMs <= CAPTURE_LOCK_STALE_MS) return false;
    const quarantine = `${path}.stale-${process.pid}-${randomUUID()}`;
    try {
      await rename(path, quarantine);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    const moved = await stat(quarantine).catch(() => undefined);
    if (moved !== undefined && Date.now() - moved.mtimeMs <= CAPTURE_LOCK_STALE_MS) {
      await this.restoreQuarantinedLock(path, quarantine);
      return false;
    }
    await rm(quarantine, { force: true }).catch(() => undefined);
    return true;
  }

  private async restoreQuarantinedLock(path: string, quarantine: string): Promise<void> {
    try {
      const raw = await readFile(quarantine, "utf8");
      const handle = await open(path, "wx");
      try {
        await handle.writeFile(raw, "utf8");
      } finally {
        await handle.close();
      }
    } catch {
      // Another caller already created a lock; keep that owner in place.
    } finally {
      await rm(quarantine, { force: true }).catch(() => undefined);
    }
  }

  private createDreamLockHandle(
    path: string,
    token: string,
    heartbeatMs: number,
  ): Extract<DreamLockResult, { readonly ok: true }> {
    let released = false;
    let lost = false;
    const ownsLock = async (): Promise<boolean> => {
      try {
        return lockTokenFrom(await readFile(path, "utf8")) === token;
      } catch {
        return false;
      }
    };
    const refresh = async (): Promise<void> => {
      if (released || lost) return;
      if (!(await ownsLock())) {
        lost = true;
        return;
      }
      const now = new Date();
      await utimes(path, now, now).catch(() => {
        lost = true;
      });
    };
    const interval = setInterval(
      () => {
        void refresh();
      },
      Math.max(1, heartbeatMs),
    );
    interval.unref();
    const verify = async (): Promise<boolean> => {
      if (released || lost) return false;
      const owned = await ownsLock();
      if (!owned) lost = true;
      return owned;
    };
    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      clearInterval(interval);
      if (!(await ownsLock())) return;
      await rm(path, { force: true }).catch(() => undefined);
    };
    return { ok: true, verify, release };
  }

  async acquireDreamLock(
    projectKey: string,
    sessionId: string,
    options: DreamLockOptions = {},
  ): Promise<DreamLockResult> {
    const path = this.lockPath(projectKey);
    await mkdir(this.dirFor(projectKey), { recursive: true });
    const token = randomUUID();
    const payload = JSON.stringify({
      v: 2,
      token,
      pid: process.pid,
      hostname: hostname(),
      sessionId,
      startedAt: new Date().toISOString(),
    });
    const heartbeatMs = options.heartbeatMs ?? CAPTURE_LOCK_HEARTBEAT_MS;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let created = false;
      try {
        const handle = await open(path, "wx");
        created = true;
        try {
          await handle.writeFile(payload, "utf8");
        } finally {
          await handle.close();
        }
        return this.createDreamLockHandle(path, token, heartbeatMs);
      } catch (error) {
        if (created) {
          await rm(path, { force: true }).catch(() => undefined);
          return {
            ok: false,
            message: `Cannot acquire dream lock at ${path}: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          return {
            ok: false,
            message: `Cannot acquire dream lock at ${path}: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
        if (attempt === 0) {
          const reclaimed = await this.reclaimStaleDreamLock(path);
          if (reclaimed) continue;
        }
        return {
          ok: false,
          message: "Dream is already running in another session.",
          contended: true,
        };
      }
    }
    return {
      ok: false,
      message: "Dream is already running in another session.",
      contended: true,
    };
  }
}
