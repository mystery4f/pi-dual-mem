/**
 * Portable `~` paths: forward slashes and `~` for the user's home directory.
 * Used by memory output paths and by config defaults (e.g. `dataDir`).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { homedir } from "node:os";

export function displayMemoryPath(dir: string, home: string = homedir()): string {
  const normalized = dir.replaceAll("\\", "/");
  const homePosix = home.replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalized === homePosix) return "~";
  if (normalized.startsWith(`${homePosix}/`)) return `~/${normalized.slice(homePosix.length + 1)}`;
  return normalized;
}
