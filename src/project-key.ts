/**
 * Project identity: a stable key derived from the `origin` git remote when
 * usable, otherwise the first usable git remote in name order, falling back
 * to the git common-directory root (or the real absolute cwd outside git). The key is then encoded into
 * one safe directory name so two clones of the same repository share a store.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProjectIdentity {
  /** Normalized remote URL, or `local/<absolute root>` when no usable remote exists. */
  readonly key: string;
  /** Repository root for a git checkout, or the real absolute cwd otherwise. */
  readonly root: string;
  readonly source: "remote" | "local";
  readonly remoteName?: string;
  readonly remoteUrl?: string;
}

interface RemoteEntry {
  readonly name: string;
  readonly url: string;
}

/**
 * Resolve the project key for a working directory. Git commands run with
 * `-C <cwd>` so a subdirectory resolves to its repository root.
 */
export interface ProjectKeyOptions {
  /** Manual key from settings; applies to the current settings scope. */
  readonly projectKey?: string;
  /** Alias key to canonical key, letting several remotes share one store. */
  readonly aliases?: Readonly<Record<string, string>>;
}

/**
 * Apply manual project-key overrides and aliases to a derived key. A manual
 * key wins and is returned as-is; otherwise the derived key is aliased once.
 */
export function resolveProjectKey(derivedKey: string, options: ProjectKeyOptions = {}): string {
  if (options.projectKey !== undefined) return options.projectKey;
  return options.aliases?.[derivedKey] ?? derivedKey;
}

export async function resolveProjectIdentity(cwd: string): Promise<ProjectIdentity> {
  let root: string;
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      windowsHide: true,
    });
    root = stdout.trim();
    if (root === "") throw new Error("empty git root");
  } catch {
    const sharedRoot = await sharedRootFromCommonDir(cwd);
    if (sharedRoot !== undefined)
      return { key: localKey(sharedRoot), root: sharedRoot, source: "local" };
    const absolute = await realpath(cwd).catch(() => resolve(cwd));
    return { key: localKey(absolute), root: absolute, source: "local" };
  }

  const remotes = await readRemotes(root);
  for (const remote of remotes) {
    const normalized = normalizeRemoteUrl(remote.url);
    if (normalized === undefined) continue;
    return {
      key: normalized,
      root,
      source: "remote",
      remoteName: remote.name,
      remoteUrl: remote.url,
    };
  }
  // No usable remote: share one key across every worktree through the git
  // common directory, so memory stores, captures and the dream lock are shared.
  // Falls back to the toplevel on a git too old for `--path-format=absolute`.
  const sharedRoot = (await sharedRootFromCommonDir(root)) ?? root;
  return { key: localKey(sharedRoot), root: sharedRoot, source: "local" };
}

/**
 * Resolve the shared repository root from the git common directory so all
 * worktrees of one repository map to a single project key. A directory named
 * `.git` gives its parent as the root; any other common directory is used only
 * when it is itself a bare repository, so a submodule's admin directory or a
 * separate git dir returns undefined and the caller keeps the toplevel. Returns
 * undefined when git lacks `--path-format=absolute` or the call fails.
 */
async function sharedRootFromCommonDir(dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { windowsHide: true },
    );
    const commonDir = stdout.trim();
    if (commonDir === "") return undefined;
    if (basename(commonDir) === ".git") return dirname(commonDir);
    const { stdout: bare } = await execFileAsync(
      "git",
      ["--git-dir", commonDir, "rev-parse", "--is-bare-repository"],
      { windowsHide: true },
    );
    return bare.trim() === "true" ? commonDir : undefined;
  } catch {
    return undefined;
  }
}

async function readRemotes(root: string): Promise<RemoteEntry[]> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", root, "config", "--get-regexp", "^remote\\..*\\.url$"],
      { windowsHide: true },
    );
    const remotes: RemoteEntry[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (line.trim() === "") continue;
      const match = /^remote\.(.+)\.url\s+(.*)$/.exec(line);
      if (!match) continue;
      const name = match[1] ?? "";
      const url = match[2] ?? "";
      if (name !== "" && url !== "") remotes.push({ name, url });
    }
    return remotes.sort((left, right) => {
      if (left.name === "origin" && right.name !== "origin") return -1;
      if (right.name === "origin" && left.name !== "origin") return 1;
      return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
    });
  } catch {
    return [];
  }
}

/**
 * Normalize a remote URL to `host[:port]/path`. Returns undefined for local
 * paths and file URLs, which cannot identify a shared project across clones.
 */
export function normalizeRemoteUrl(raw: string): string | undefined {
  const value = raw.trim();
  if (value === "") return undefined;
  if (value.toLowerCase().startsWith("file:")) return undefined;
  if (isLocalPath(value)) return undefined;

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    const scp = /^(?:[^@/]+@)?([^:/]+)(?::(\d+))?:(.+)$/.exec(value);
    if (!scp) return undefined;
    const host = (scp[1] ?? "").toLowerCase();
    const port = scp[2] === undefined ? "" : `:${scp[2]}`;
    const path = cleanRemotePath(scp[3] ?? "");
    if (host === "" || path === "") return undefined;
    return `${host}${port}/${path}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (parsed.protocol === "file:") return undefined;
  const host = parsed.hostname.toLowerCase();
  if (host === "") return undefined;
  const port = parsed.port === "" ? "" : `:${parsed.port}`;
  const path = cleanRemotePath(parsed.pathname);
  if (path === "") return undefined;
  return `${host}${port}/${path}`;
}

function cleanRemotePath(path: string): string {
  let cleaned = path.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  if (cleaned.toLowerCase().endsWith(".git")) cleaned = cleaned.slice(0, -4);
  return cleaned.replace(/\/+$/, "");
}

function isLocalPath(value: string): boolean {
  if (value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) return true;
  if (value.startsWith("~/") || value.startsWith("~\\")) return true;
  if (value.startsWith("\\\\")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(value)) return true;
  return false;
}

/**
 * Encode a project key into one directory name. Separators become `__`; every
 * character Windows forbids becomes `_`; trailing dots and spaces are removed;
 * device names get a leading underscore. A name over 200 UTF-8 bytes is cut to
 * 191 bytes and suffixed with `-<sha256[0..8]>`, staying within 200 bytes.
 */
export function encodeProjectKey(
  key: string,
  platform: NodeJS.Platform = process.platform,
): string {
  let encoded = key.replace(/[\\/]/g, "__");
  encoded = Array.from(encoded, (char) =>
    char.charCodeAt(0) < 32 || '<>:"|?*'.includes(char) ? "_" : char,
  ).join("");
  encoded = encoded.replace(/[. ]+$/g, "");
  if (platform === "win32") {
    // Device names are rejected by Windows even with an extension.
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(encoded)) encoded = `_${encoded}`;
  }
  if (encoded === "") encoded = "_";
  if (Buffer.byteLength(encoded, "utf8") > 200) {
    encoded = `${truncateUtf8(encoded, 191)}-${shortHash(key)}`;
  }
  return encoded;
}

function truncateUtf8(value: string, maxBytes: number): string {
  let bytes = 0;
  let result = "";
  for (const char of value) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (bytes + charBytes > maxBytes) break;
    result += char;
    bytes += charBytes;
  }
  return result;
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

/**
 * `local/` followed by the absolute path without its leading separator, so
 * POSIX and Windows keys share one shape: `local/home/me/proj`, `local/C:/work/repo`.
 */
function localKey(root: string): string {
  return `local/${toPosixPath(root).replace(/^[\\/]+/, "")}`;
}

function toPosixPath(path: string): string {
  return isAbsolute(path) ? path.replace(/\\/g, "/") : path;
}

/** Resolve a project-scoped JSON sidecar path under a data directory. */
export function projectPath(
  dataDir: string,
  segments: readonly string[],
  encodedProjectKey: string,
): string {
  return join(dataDir, ...segments, `${encodedProjectKey}.json`);
}
