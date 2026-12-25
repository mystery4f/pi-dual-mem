# Dream review gate handoff (2026-12-25)

- Reviewer: t1b4
- Range: `origin/main..HEAD`
- Result: no blocking findings; four non-blocking findings were accepted and fixed.

## Findings and resolution

- `src/dream-state.ts` `mergeManualRequest`: restoring an older claimed request
  could overwrite a request queued while the dream was running. The merge now
  lets the request with the newer `requestedAt` win conflicting fields.
- `src/dream-triggers.ts` `startManualDream`: a manually started dream that
  reported overlap left its claimed request neither executed nor restored. The
  claimed request is now restored on overlap, matching `runPendingTriggers`.
- `src/bundle-transaction.ts` `applyBundleImmediately`: a failure to record the
  review decision after the bundle was applied and finalized returned a failure
  even though the change had taken effect. It now returns success when the
  bundle was finalized, while `confirmBundle` keeps reporting the failure.
- `src/entry-rules.ts` `resolveEntryLimits`: the default upper bound clamp was
  removed. Configured limits are clamped with `Math.min` against the defaults
  again.

## Tests

- `test/unit/dream-triggers.test.ts`: older restore does not override a newer
  queued request; overlapping manual start restores the claimed request.
- `test/unit/bundle-transaction.test.ts`: applied profile bundle still returns
  success when recording its decision fails.
- `test/unit/entry-rules.test.ts`: configured limits are clamped to defaults and
  lower explicit limits are kept.
