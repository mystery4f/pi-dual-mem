# ADR-0054 — Confirmed recall defaults to zero

## Background

ADR-0046 added opt-in automatic recall with two buckets: matched confirmed library entries (`maxConfirmed`, default 3) and pending review proposals (`maxPending`). The confirmed bucket duplicates what the resident index already carries every turn, so the owner wants recall to drive the pending review queue by default.

## Decision

Keep the confirmed recall path and the `recall.auto.maxConfirmed` key, but change its default from 3 to 0 everywhere: config loader defaults, `/dual-mem config-fill`, the JSON schema and the config panel's displayed default. With the default, automatic recall surfaces only pending review proposals even when confirmed entries match; setting `maxConfirmed` above 0 opts into confirmed recall exactly as before. All other recall behaviour (wrapper, warnings, disclaimer, `maxPending`, `maxChars`) is unchanged.

## Rejected options

- Remove the confirmed recall path and the key entirely. The owner reconsidered: some users may still want matched confirmed entries, and an explicit opt-in preserves that without forcing it on by default.

## Consequences

Recall by itself shows only pending proposals; confirmed entries arrive through the resident index unless the user opts in with `maxConfirmed > 0`. Existing configs with an explicit `maxConfirmed` keep their value.
