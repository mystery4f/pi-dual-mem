# ADR-0095 — One canonical entry-name normalization rule

## Background

Five modules normalized names and text for comparisons with near-identical but
subtly different rules:

- `src/dream-duplicates.ts` (`normalizeDuplicateName`): NFKC, trim, lowercase,
  collapse whitespace.
- `src/provisional-store.ts` (`normalizeCandidateName`): NFKC, trim, lowercase,
  collapse whitespace.
- `src/documentation-duplicates.ts` (`normalizeForMatch`): lowercase, collapse
  whitespace, trim — no NFKC fold.
- `src/dream-prompt.ts` (`normalizeName`): trim, lowercase, collapse
  whitespace — no NFKC fold.
- `src/curate.ts` (`normalizeForChecks` / `normalizeForMatch`): manual
  full-width ASCII folding to ASCII, U+3000 to a space, lowercase, collapse
  whitespace; only the matcher trims.

Because each copy decided equality on its own, duplicate detection, dream
findings, provisional candidate signatures, rejections and curation could
disagree about whether two names were the same. Full-width and compatibility
forms were the most visible mismatch.

## Decision

- Add `src/entry-name.ts` with `normalizeEntryNameKey(value)` as the canonical
  rule: NFKC compatibility folding, lowercase, collapse whitespace runs to one
  ASCII space, trim.
- Export `normalizeEntryNameText(value)` as the named whole-text variant: the
  same NFKC fold, lowercase and whitespace collapse without the final trim.
  It exists for prompt checks that keep their own boundary handling.
- Route all five callers through the canonical module:
  `dream-duplicates.ts`, `provisional-store.ts`, `documentation-duplicates.ts`,
  `dream-prompt.ts` and `curate.ts` use `normalizeEntryNameKey` for name,
  candidate and field matching, and `normalizeEntryNameText` for the curate
  prompt checks. `review-store.ts` calls `normalizeEntryNameKey` directly.
- Keep the existing exported names `normalizeDuplicateName`,
  `normalizeCandidateName` and `normalizeForMatch` as compatibility aliases
  that re-export the canonical key. They hold no rule of their own.
- `documentation-duplicates.ts` folds document characters with NFKC inside its
  line-map scanner so the exact-phrase search compares the same normalized form
  as the entry content.

## Rejected alternatives

- **Keep a private stricter copy in each caller**: the disagreement that
  motivated this ADR would remain; variations belong in one module with a name.
- **Use lowercase-only as the canonical rule**: it would drop the NFKC behavior
  already shipped in dream duplicate detection and candidate signatures, changing
  existing signatures and duplicate groupings for full-width input.
- **Add a parameterized normalization function with option flags**: callers
  would still choose their own combination and could drift again; the only
  observed legitimate difference is the untrimmed whole-text scan, which is a
  named variant instead.
- **Replace `normalizeEntryName` in `entry-store.ts`**: that rule preserves the
  stored display name and only folds line breaks; it is not a comparison key.

## Consequences

- Dedupe, dream findings, candidate signatures, rejection fingerprints and
  curation matching share one equality key; names that differ only by NFKC
  compatibility forms, case or whitespace compare equal everywhere.
- Existing tests keep passing; `test/unit/entry-name.test.ts` covers the rule,
  its whole-text variant and cross-caller agreement.
- Future comparison needs add a named variant in `src/entry-name.ts` rather
  than another local normalizer.

## Acceptance links

- Canonical key, untrimmed whole-text variant, idempotence and cross-caller
  agreement: `test/unit/entry-name.test.ts`.
- Candidate signature and normalized-name behavior:
  `test/unit/provisional-store.test.ts`.
- Dream findings and near-duplicate reporting: `test/unit/dream.test.ts`.
- Documentation duplicate matching: `test/unit/documentation-duplicates.test.ts`.
- Curation matching and full-width prompt checks: `test/unit/curate.test.ts`.
