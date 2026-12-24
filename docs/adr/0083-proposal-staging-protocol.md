# ADR-0083 — One staging protocol for the seven proposal tools

## Background

`DreamProposalTools` in `src/dream-toolbox.ts` exposed `proposeUpsert`,
`proposeDelete`, `proposeMerge`, `proposeMove`, `proposeCreateDomain`,
`proposeUpdateDomain` and `withdrawProposal`. Each of the six proposal-writing
methods repeated the same staging preamble: the `run.finished` guard, entry
scope parsing with error-box short-circuiting, category validation with the
same `Proposal refused [E_INVALID]` text, required name/description/content
parsing, optional reason parsing, entry scope spread across global, profile and
domain operations, and the final delegation to `stageProposal`. Merge and move
assembled multiple operations by hand from that duplicated parsing.

A new proposal tool or a new shared validation rule had to be copied into each
method. The public tool names and schemas had to remain identical, so this was
an internal protocol refactor only.

## Decision

- Add one deep helper, `DreamProposalTools.stageProposalRequest(state, args,
  spec)`, plus a `ProposalRequestReader` and operation assembly helpers inside
  `src/dream-toolbox.ts`.
- `stageProposalRequest` owns the finished guard, creates the reader, catches
  the reader's refusal signal, formats the `Proposal refused [CODE]: ...`
  protocol, and passes the assembled operations, summary and reason to the
  existing `stageProposal` validation and staging step.
- `ProposalRequestReader` owns the shared field readers: scope parsing with
  `readEntryScope`, category validation against `MEMORY_CATEGORIES`, trimmed
  name/description parsing, raw content parsing, optional operation reason
  parsing, error-box short-circuiting and refusal construction.
- Each `propose*` method becomes a thin descriptor: it calls the reader in the
  original validation order and returns an operation list, summary and reason.
  Merge and move supply their multi-operation expansion through the same
  operation helpers.
- Operation assembly (`upsertOperation`, `deleteOperation`,
  `createDomainOperation`, `updateDomainOperation`) is shared: scope spread and
  optional reason inclusion happen in one place.
- Public tool names, parameter schemas, validation messages, refusal codes and
  resulting operations stay identical. `withdrawProposal` keeps its existing
  behavior and does not use the proposal request parser.

## Rejected alternatives

- **Leave the guards repeated per method**: each tool would keep its own copy
  of the finished guard, error-box checks and refusal text, and any new refusal
  rule would drift between methods.
- **Split the proposal tools into per-operation modules**: the four toolbox
  group classes are already the right seam; splitting them would widen the
  public surface without removing the shared staging protocol.
- **Make the parser throw errors to the tool runner**: the tool adapter would
  turn parser messages into generic tool failures instead of the exact
  validation/refusal results callers expect. The reader uses an internal
  refusal signal that `stageProposalRequest` catches and renders.
- **Move `withdrawProposal` into the same protocol**: withdrawal has its own
  argument shape (bundle or persisted id), its own refusal text and no
  operations, so folding it into the staging parser would change its contract.

## Consequences

- The staging protocol lives in one helper and one reader; the six propose
  methods only declare their fields and operation shape.
- `test/unit/dream-toolbox.test.ts` covers the shared parser through public
  methods: invalid category refusal, error-box short-circuiting and the
  finished guard. Existing proposal and integration tests keep proving the
  resulting operations and refusal codes.
- Adding a new proposal tool starts from a descriptor and its operation helper
  rather than a copied guard chain.
- Future validation changes belong in `ProposalRequestReader` or the shared
  operation helpers; `stageProposal` remains the validation and conflict step.
