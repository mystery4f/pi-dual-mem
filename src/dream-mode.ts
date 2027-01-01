/**
 * Dream run modes: light session-end intake and full curation.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

export type DreamRunMode = "full" | "light";

export const DREAM_RUN_MODES: readonly DreamRunMode[] = ["full", "light"];

/** Default turn cap for light session-end runs. */
export const DREAM_LIGHT_MAX_TOOL_TURNS = 16;

export function isDreamRunMode(value: unknown): value is DreamRunMode {
  return value === "full" || value === "light";
}

/** Parse an untrusted mode string, returning undefined when it is not a known mode. */
export function parseDreamRunMode(value: unknown): DreamRunMode | undefined {
  return isDreamRunMode(value) ? value : undefined;
}

/** Storage key for a mode's conversation, checkpoint and journal. Full keeps the legacy key. */
export function dreamModeStorageKey(projectKey: string, mode: DreamRunMode): string {
  return mode === "full" ? projectKey : `${projectKey}::${mode}`;
}

/** Human-readable display label for a mode-scoped storage key. */
export function dreamModeStorageLabel(storageKey: string): string {
  const suffix = "::light";
  if (!storageKey.endsWith(suffix)) return storageKey;
  const projectPart = storageKey.slice(0, -suffix.length);
  return projectPart === "" ? storageKey : `${projectPart} (light)`;
}

/** Split a mode-scoped storage key back into its project key and run mode. */
export function parseDreamModeStorageKey(storageKey: string): {
  readonly projectKey: string;
  readonly mode: DreamRunMode;
} {
  const suffix = "::light";
  if (storageKey.endsWith(suffix)) {
    const projectKey = storageKey.slice(0, -suffix.length);
    if (projectKey !== "") return { projectKey, mode: "light" };
  }
  return { projectKey: storageKey, mode: "full" };
}
