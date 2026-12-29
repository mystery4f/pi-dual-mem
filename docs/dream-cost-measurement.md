# Dream run cost measurement: full vs light

Measured on 2026-12-29 (UTC) on the author's Linux host (kernel `7.3.11-arch1-2`, Node `v26.14.0`, pi `1.11.0`), against an isolated copy of the real `~/.pi/agent/dual-mem` data directory. The real data directory and the real agent configuration were not modified.

This note records the evidence behind the cost accounting and per-mode averages in [ADR-0121](adr/0121-dream-cost-and-mode-view.md).

## Environment and data

- Real data directory snapshot: 174 dream run records under `dreams/runs/`, written between `2026-12-27T04:34:41.918Z` and `2026-12-29T08:29:17.476Z`.
- Legacy outcome distribution in that snapshot: 77 `completed`, 9 `failed`, 88 `skipped` (77 `daily-call-limit`, 11 `no-new-input`). None of the 174 records carries `cost` or `mode`; they count as `full` in stats and contribute no cost averages.
- Tested completion model: `magpie/opencode-go/deepseek-v4.1-flash` with thinking `medium`, set only in the temporary agent-dir configuration copy.
- Tested project: `github.com/mystery4f/pi-market` with 2 unconsumed captures (one user turn and one assistant reply). The configured `magpie/group/free-mini` model could not complete any run because the provider returned HTTP 409 `model_at_capacity`.

## Model availability note

`magpie/group/free-mini` was tried first as configured. All 19 attempts that produced a run record (10 light, 9 full, each on a fresh copy of the pristine snapshot for project `github.com/mystery4f/pi-dual-mem`, which had 50 unconsumed captures) ended with:

`Dream failed: dream model returned no answer: model_error ("FreePi: This model is busy right now. Try again in a few minutes, or switch models with /model. (HTTP 409, model_at_capacity, ...)") (after 3 attempts)`

Those failed records still carried cost and mode, for example the first light attempt:

```json
{
  "version": 1,
  "at": "2026-12-29T15:35:18.478Z",
  "projectKey": "github.com/mystery4f/pi-dual-mem",
  "mode": "light",
  "outcome": "failed",
  "modelCalls": 1,
  "cost": { "modelCalls": 9, "toolCalls": 11, "promptChars": 8292, "estimatedTokens": 2195 },
  "model": "magpie/group/free-mini",
  "scanned": 50
}
```

The failed records were left out of the merged stats below, which use only completed/real production records. With the provider unavailable, the measurement moved to `magpie/opencode-go/deepseek-v4.1-flash` on a small-backlog project so both modes could finish inside light's turn budget.

## Method

- One pristine snapshot of `~/.pi/agent/dual-mem` was taken before any run.
- For each run, a fresh copy of the snapshot was made, so light and full started from identical captures, checkpoints and library state.
- Each copy got its own temporary agent directory: a copy of `models.json` and a copy of `pi-dual-mem.json` whose `dataDir` pointed at the copy and whose `dream.model` was `{ "provider": "magpie", "id": "opencode-go/deepseek-v4.1-flash", "thinking": "medium" }`.
- The run was triggered from the project checkout directory `.../github.com/mystery4f/pi-market` (so the project key resolved to `github.com/mystery4f/pi-market`) with:

```sh
pi --agent-dir <tempAgentDir> --no-session -ne -e <worktree>/src/index.ts --mode rpc
```

- On stdin, a single prompt line was sent: `{"id":"1","type":"prompt","message":"/dual-mem dream-session-end"}` for `light` and `/dual-mem dream-nightly` for `full`. The command replies `handled` immediately and the dream run continues in the background, so each run was awaited by watching for the new run record under `<dataDir>/dreams/runs/`.
- Each mode succeeded on its first attempt.

## Measured run records

### light

File `dreams/runs/2026-12-29T16-17-34-736Z-a11c56d4.json`:

```json
{
  "version": 1,
  "at": "2026-12-29T16:17:34.736Z",
  "projectKey": "github.com/mystery4f/pi-market",
  "mode": "light",
  "outcome": "completed",
  "modelCalls": 1,
  "cost": {
    "modelCalls": 8,
    "toolCalls": 15,
    "promptChars": 7711,
    "estimatedTokens": 1963
  },
  "model": "magpie/opencode-go/deepseek-v4.1-flash",
  "candidatesProduced": 0,
  "scanned": 2,
  "consumed": 2,
  "reportPath": ".../dreams/2026-12-29T16-17-34-736Z.md"
}
```

### full

File `dreams/runs/2026-12-29T16-18-03-258Z-e4a041cc.json`:

```json
{
  "version": 1,
  "at": "2026-12-29T16:18:03.258Z",
  "projectKey": "github.com/mystery4f/pi-market",
  "mode": "full",
  "outcome": "completed",
  "modelCalls": 1,
  "cost": {
    "modelCalls": 3,
    "toolCalls": 4,
    "promptChars": 14739,
    "estimatedTokens": 3808
  },
  "model": "magpie/opencode-go/deepseek-v4.1-flash",
  "candidatesProduced": 0,
  "scanned": 2,
  "consumed": 2,
  "reportPath": ".../dreams/2026-12-29T16-18-03-258Z.md"
}
```

Both reports said 2 captures scanned, 2 consumed, no new candidates: the only captures were the user's push request and the assistant's push receipt, which produced no memory candidate.

## `dream-stats` (last 7 days)

Merged data directory: the real 174 legacy records plus the two new records above (176 records total). Raw output of `/dual-mem dream-stats` captured through RPC notify at `2026-12-29T16:20:26Z`:

```text
Dream stats (last 7 days)
- runs: 176
- executor starts: 88
- failures: 9
- skipped: 88
- candidates produced: 31
- models: magpie/group/free-mini, magpie/opencode-go/deepseek-v4.1-flash
By mode:
- full: runs 175 (1 with cost) · avg model calls 3 · avg tool calls 4 · avg prompt chars 14739 · avg estimated tokens 3808
- light: runs 1 · avg model calls 8 · avg tool calls 15 · avg prompt chars 7711 · avg estimated tokens 1963
- run records: /tmp/dream-cost-f6f9dd/statsData/dreams/runs
```

The 9 failures and 88 skipped runs are all legacy records from the real snapshot; neither new record failed or was skipped.

## Comparison (one completed run per mode)

| Field | light | full | light vs full |
| --- | ---: | ---: | ---: |
| Outcome | completed | completed | equal |
| Candidates produced | 0 | 0 | equal |
| Scanned / consumed | 2 / 2 | 2 / 2 | equal |
| `cost.modelCalls` | 8 | 3 | 2.67× (more) |
| `cost.toolCalls` | 15 | 4 | 3.75× (more) |
| `cost.promptChars` | 7711 | 14739 | 0.523× (47.3% less) |
| `cost.estimatedTokens` | 1963 | 3808 | 0.515× (48.5% less) |

Conclusion from this sample: light cut the per-run prompt footprint roughly in half (about 47% fewer prompt chars, about 48% fewer estimated tokens), matching the smaller light instruction set. It did not reduce model or tool calls here: on a tiny two-capture backlog the light run spent more assistant answers and tool calls than full (8 vs 3 model calls, 15 vs 4 tool calls) and completed on its last allowed turn. So prompt-size savings are clear, while call-count savings are not demonstrated by this sample and can go the other way for small inputs.

## Caveats

- Single run per mode on one project with one user turn; no variance or average across runs is available. The per-mode averages printed by `dream-stats` for light come from that single record.
- Full runs against a continuous conversation context, while light starts a fresh conversation (empty history) per project; this is a real mode difference, not controlled away here.
- `cost.promptChars` and `cost.estimatedTokens` are the largest instructions-plus-prompt size per attempt, not cumulative tokens sent; `estimatedTokens` is a deterministic approximation from the injection estimator (CJK characters count as one token each, other characters as one token per four), not provider-reported usage.
- The 174 legacy records have no `cost` and no `mode`, so they are counted as `full` runs but excluded from cost averages; the merged stats' `full` average therefore comes from one record only.
- The measured model (`deepseek-v4.1-flash`) differs from the configured model (`free-mini`) because of the provider 409 outage; call counts and prompt sizes may vary by model, provider, and run.
- Failed free-mini records (19 attempts) were kept in the temporary experiment directory for audit but not merged into the stats; they were retried up to 3 times per attempt, so their costs reflect failure-path retries, not a completed light/full comparison.
