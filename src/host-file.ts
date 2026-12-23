/**
 * Host-scoped file naming for sidecars that Syncthing shares between
 * machines. Each machine writes only its own `<base>-<host><ext>` file;
 * readers merge every host's file plus the legacy unsuffixed name, and skip
 * Syncthing conflict copies.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readdir } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

const SYNC_CONFLICT_MARKER = ".sync-conflict-";

/** Normalize a hostname into a filename-safe slug: lowercase, `[a-z0-9-]` only. */
export function hostSlug(host: string = hostname()): string {
  return host.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
}

/** `<base>-<host><ext>`; the extension includes its leading dot. */
export function hostScopedName(base: string, ext: string, host: string = hostname()): string {
  return `${base}-${hostSlug(host)}${ext}`;
}

export function hostScopedPath(
  dir: string,
  base: string,
  ext: string,
  host: string = hostname(),
): string {
  return join(dir, hostScopedName(base, ext, host));
}

export function isSyncConflictName(name: string): boolean {
  return name.includes(SYNC_CONFLICT_MARKER);
}

/**
 * Whether a directory entry belongs to the host-scoped family for `base`/`ext`:
 * the legacy `<base><ext>` or any `<base>-<host><ext>`. Syncthing conflict
 * copies never match.
 */
export function isHostScopedFileName(name: string, base: string, ext: string): boolean {
  if (isSyncConflictName(name)) return false;
  if (name === `${base}${ext}`) return true;
  if (!name.startsWith(`${base}-`) || !name.endsWith(ext)) return false;
  return name.length > base.length + 1 + ext.length;
}

/** List every host-scoped and legacy file for `base`/`ext` in `dir`, sorted. */
export async function listHostScopedFiles(
  dir: string,
  base: string,
  ext: string,
): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return [];
    throw error;
  }
  return names
    .filter((name) => isHostScopedFileName(name, base, ext))
    .sort()
    .map((name) => join(dir, name));
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String((error as { code?: unknown }).code) === code
  );
}
