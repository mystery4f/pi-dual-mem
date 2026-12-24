/**
 * The one canonical entry- and candidate-name normalization rule (ADR-0095).
 * Duplicate detection, provisional candidate signatures and curation matching
 * all compare keys produced here, so two names cannot be considered equal by
 * one feature and different by another.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/**
 * Canonical entry-name key: NFKC compatibility folding (full-width forms,
 * compatibility characters and ideographic spaces), lowercase, collapsed
 * whitespace and trimming.
 */
export function normalizeEntryNameKey(value: string): string {
  return normalizeEntryNameText(value).trim();
}

/**
 * Whole-text variant: the same NFKC fold, lowercase and whitespace collapse
 * without the final trim. Used for prompt checks that keep their own boundary
 * handling.
 */
export function normalizeEntryNameText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
}
