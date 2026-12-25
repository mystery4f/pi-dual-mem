/**
 * Shared entry-limit resolution and profile target rules used by the CRUD
 * tools, the dream prompt, legacy validation and the bundle transaction.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { DEFAULT_DESCRIPTION_LIMIT, DEFAULT_ENTRY_BODY_LIMIT } from "./entry-file.js";
import { profileDocumentUpsertError } from "./library-descriptions.js";

export interface EntryLimits {
  readonly descriptionLimit: number;
  readonly bodyLimit: number;
}

export interface EntryLimitSources {
  readonly descriptionLimit?: number;
  readonly bodyLimit?: number;
  readonly descriptionCharLimit?: number;
  readonly entryBodyCharLimit?: number;
}

/** Resolve description/body character limits from config or explicit overrides. */
export function resolveEntryLimits(sources: EntryLimitSources = {}): EntryLimits {
  return {
    descriptionLimit: Math.min(
      sources.descriptionLimit ?? sources.descriptionCharLimit ?? DEFAULT_DESCRIPTION_LIMIT,
      DEFAULT_DESCRIPTION_LIMIT,
    ),
    bodyLimit: Math.min(
      sources.bodyLimit ?? sources.entryBodyCharLimit ?? DEFAULT_ENTRY_BODY_LIMIT,
      DEFAULT_ENTRY_BODY_LIMIT,
    ),
  };
}

/** Whether a profile upsert targets a valid profile document name. */
export function profileTargetIssue(
  name: string,
  existingProfileNames: readonly string[] = [],
): string | undefined {
  return profileDocumentUpsertError(name, existingProfileNames);
}
