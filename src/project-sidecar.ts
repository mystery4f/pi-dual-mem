/**
 * Shared persistence for project sidecar JSON files. One seam owns directory
 * creation, the per-file lock, atomic replacement and the damaged-file policy;
 * each store keeps its own path layout, validation and domain transitions.
 * Host-scoped families are listed by their caller and read through
 * `readSidecarFamily`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWrite, withFileLock } from "./file-lock.js";
import { encodeProjectKey } from "./project-key.js";

/** Validate one decoded sidecar body; returning undefined rejects the file as absent. */
export type SidecarParser<T> = (value: unknown) => T | undefined;

/**
 * Read one sidecar. A missing, unreadable, malformed or rejected file yields
 * undefined so callers can treat every damaged sidecar as absent.
 */
export async function readSidecar<T>(
  path: string,
  parse: SidecarParser<T>,
): Promise<T | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  try {
    return parse(value);
  } catch {
    return undefined;
  }
}

/** Write one sidecar while holding its lock, creating the directory first. */
async function writeSidecarLocked<T>(path: string, value: T): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Replace one sidecar with pretty-printed JSON while holding its lock. */
export async function writeSidecar<T>(path: string, value: T): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await withFileLock(`${path}.lock`, () => writeSidecarLocked(path, value));
}

export interface UpdateSidecarOptions<T> {
  /**
   * Current-value reader for a family wider than `path`, such as every
   * host-scoped copy. Defaults to reading `path` with `parse`.
   */
  readonly read?: () => Promise<T | undefined>;
}

/**
 * Read-modify-write one sidecar while holding its lock. The updater receives
 * the current value (or undefined) and must return the next value to persist.
 */
export async function updateSidecar<T>(
  path: string,
  parse: SidecarParser<T>,
  update: (current: T | undefined) => T | Promise<T>,
  options: UpdateSidecarOptions<T> = {},
): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  return withFileLock(`${path}.lock`, async () => {
    const current =
      options.read === undefined ? await readSidecar(path, parse) : await options.read();
    const next = await update(current);
    await writeSidecarLocked(path, next);
    return next;
  });
}

/**
 * Read a caller-supplied host-scoped family and keep the value `prefer` picks
 * against the latest candidate; rejected or damaged members are skipped.
 */
export async function readSidecarFamily<T>(
  paths: readonly string[],
  parse: SidecarParser<T>,
  prefer: (candidate: T, current: T) => boolean,
): Promise<T | undefined> {
  let latest: T | undefined;
  for (const path of paths) {
    const value = await readSidecar(path, parse);
    if (value === undefined) continue;
    if (latest === undefined || prefer(value, latest)) latest = value;
  }
  return latest;
}

/**
 * Shell for one project-scoped sidecar family: every store under
 * `<dataDir>/<segments>/` shares the directory, path and load/save/update
 * plumbing and keeps only its parser, file name and domain transitions.
 */
export class ProjectSidecarStore<T> {
  protected dataDir: string;
  private readonly segments: readonly string[];
  private readonly parse: (value: unknown, projectKey: string) => T | undefined;

  constructor(
    dataDir: string,
    segments: readonly string[],
    parse: (value: unknown, projectKey: string) => T | undefined,
  ) {
    this.dataDir = dataDir;
    this.segments = segments;
    this.parse = parse;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return this.encodedPath(encodeProjectKey(projectKey));
  }

  /** Path for one already-encoded project key. */
  protected encodedPath(encodedProjectKey: string): string {
    return join(this.dataDir, ...this.segments, this.fileName(encodedProjectKey));
  }

  /** File name inside the family directory; host-scoped families override this. */
  protected fileName(encodedProjectKey: string): string {
    return `${encodedProjectKey}.json`;
  }

  async load(projectKey: string): Promise<T | undefined> {
    return readSidecar(this.pathFor(projectKey), (value) => this.parse(value, projectKey));
  }

  async save(projectKey: string, value: T): Promise<void> {
    await writeSidecar(this.pathFor(projectKey), value);
  }

  async update(projectKey: string, updater: (current: T | undefined) => T): Promise<T> {
    return updateSidecar(
      this.pathFor(projectKey),
      (value) => this.parse(value, projectKey),
      updater,
    );
  }
}
