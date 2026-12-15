/**
 * Portable display paths for memory output: forward slashes and `~` for the
 * user's home directory.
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
