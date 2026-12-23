/**
 * Probe whether the current platform permits creating symbolic links.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface SymlinkCapability {
  readonly supported: boolean;
  readonly reason: string;
}

let cached: SymlinkCapability | undefined;

/**
 * Try to create a symlink in a fresh temporary directory and cache the result.
 * Windows without symlink privilege fails with EPERM, restricted filesystems
 * with EACCES or ENOTSUP; `reason` carries the readable cause.
 */
export function probeSymlinkCapability(): SymlinkCapability {
  if (cached) return cached;
  const dir = mkdtempSync(join(tmpdir(), "pi-dual-mem-symlink-probe-"));
  try {
    symlinkSync(join(dir, "target"), join(dir, "link"), "file");
    cached = { supported: true, reason: "symlink creation succeeded" };
  } catch (error) {
    const detail =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : String(error);
    cached = { supported: false, reason: `symlink creation is unavailable (${detail})` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return cached;
}
