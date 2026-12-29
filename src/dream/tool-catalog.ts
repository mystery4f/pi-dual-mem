/**
 * Single source of truth for dream tool metadata: names, descriptions, input
 * schemas and handlers. Tool registration, name maps and name lists are all
 * derived from these descriptors.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { type TObject, Type } from "typebox";
import { MEMORY_CATEGORIES } from "../memory.js";
import { PROVENANCE_LEVELS } from "../provenance.js";
import type { DreamToolRunState } from "./tool-state.js";
import type { DreamToolbox } from "./toolbox.js";

export type DreamToolHandler = (
  toolbox: DreamToolbox,
  run: DreamToolRunState,
  args: Record<string, unknown>,
) => Promise<ToolExecutionResult>;

export interface DreamToolDescriptor {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly parameters: TObject;
  readonly invoke: DreamToolHandler;
}

const stringEnum = <const Values extends readonly string[]>(values: Values) =>
  Type.Enum(values, { type: "string" });
const MEMORY_SCOPE = stringEnum(["global", "domain", "profile"]);
const SEARCH_SCOPE = stringEnum(["global", "profile", "self", "domain"]);
const MEMORY_CATEGORY = stringEnum(MEMORY_CATEGORIES);
const PROVENANCE = stringEnum(PROVENANCE_LEVELS);
const USAGE = stringEnum(["any", "used", "never"]);
const CAPTURE_SCOPE = stringEnum(["window", "history"]);
const CAPTURE_STATUS = stringEnum(["all", "active", "archive"]);
const CAPTURE_KIND = stringEnum(["user", "tool", "assistant"]);
const CANDIDATE_STATUS = stringEnum(["all", "pending", "refused", "rejected", "quarantine"]);
const STRICT = { additionalProperties: false } as const;

const INVESTIGATION_TOOLS = [
  {
    key: "listDomains",
    name: "dream_list_domains",
    description:
      "List defined shared domains: description, active/default/built-in/detected state, entry count, index usage.",
    parameters: Type.Object({}, STRICT),
    invoke: (toolbox, run) => toolbox.investigation.listDomains(run),
  },
  {
    key: "projectContext",
    name: "dream_project_context",
    description:
      "Show project key/root, active/defined domains, character limits, scan-window boundary, deterministic findings, capture totals, last checkpoint and last outcome.",
    parameters: Type.Object({}, STRICT),
    invoke: (toolbox, run) => toolbox.investigation.projectContext(run),
  },
  {
    key: "searchMemories",
    name: "dream_search_memories",
    description:
      "Search memory libraries by scope, domain, category, provenance, usage, since/before modified time and query, paginated. Returns metadata lines, not bodies.",
    parameters: Type.Object(
      {
        scope: Type.Optional(SEARCH_SCOPE),
        domain: Type.Optional(Type.String()),
        category: Type.Optional(MEMORY_CATEGORY),
        provenance: Type.Optional(PROVENANCE),
        usage: Type.Optional(USAGE),
        query: Type.Optional(Type.String()),
        since: Type.Optional(Type.String()),
        before: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.searchMemories(run, args),
  },
  {
    key: "readMemory",
    name: "dream_read_memory",
    description:
      "Read one memory entry by exact name and location (profile, global, self or active shared domain): body and metadata.",
    parameters: Type.Object(
      {
        location: Type.String(),
        name: Type.String(),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.readMemory(run, args),
  },
  {
    key: "searchCaptures",
    name: "dream_search_captures",
    description:
      "Search T0 captures by query, kind, sessionId, toolName, path, since/before and status, paginated. scope=window (default, frozen scan window) or history (all captures). Short previews only.",
    parameters: Type.Object(
      {
        scope: Type.Optional(CAPTURE_SCOPE),
        query: Type.Optional(Type.String()),
        kind: Type.Optional(CAPTURE_KIND),
        sessionId: Type.Optional(Type.String()),
        toolName: Type.Optional(Type.String()),
        path: Type.Optional(Type.String()),
        status: Type.Optional(CAPTURE_STATUS),
        since: Type.Optional(Type.String()),
        before: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.searchCaptures(run, args),
  },
  {
    key: "readCapture",
    name: "dream_read_capture",
    description: "Read one T0 capture by id in full, including records outside the scan window.",
    parameters: Type.Object(
      {
        id: Type.String(),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.readCapture(run, args),
  },
  {
    key: "listCandidates",
    name: "dream_list_candidates",
    description:
      "List provisional candidates, persisted bundles, recent user rejections and policy refusals (signature, target, code, note) and quarantine records; status filter, pagination.",
    parameters: Type.Object(
      {
        status: Type.Optional(CANDIDATE_STATUS),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.listCandidates(run, args),
  },
  {
    key: "findDuplicates",
    name: "dream_find_duplicates",
    description:
      "Find deterministic duplicate/near-duplicate memory clusters by normalized name and CJK-bigram overlap (Jaccard or containment, threshold 0.5).",
    parameters: Type.Object(
      {
        scope: Type.Optional(SEARCH_SCOPE),
        domain: Type.Optional(Type.String()),
        threshold: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.findDuplicates(run, args),
  },
  {
    key: "memoryStats",
    name: "dream_memory_stats",
    description:
      "Report per-library entry counts, index usage, injection/read/list totals, never-used and stale entries, domain coverage.",
    parameters: Type.Object({}, STRICT),
    invoke: (toolbox, run) => toolbox.investigation.memoryStats(run),
  },
  {
    key: "searchDocs",
    name: "dream_search_docs",
    description:
      "Search project README*.md, AGENTS.md, docs/**/*.md (incl. ADRs) and user instruction files by keyword; paginated line hits. Not the LLM wiki vault.",
    parameters: Type.Object(
      {
        query: Type.String(),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.searchDocs(run, args),
  },
  {
    key: "readDoc",
    name: "dream_read_doc",
    description:
      "Read a project README*.md, AGENTS.md or docs/**/*.md file, or a user instruction file from dream_search_docs; line numbers, offset/limit. Not the LLM wiki vault.",
    parameters: Type.Object(
      {
        path: Type.String(),
        offset: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.readDoc(run, args),
  },
  {
    key: "readGuide",
    name: "dream_read_guide",
    description:
      'Read an on-demand dream guide on a topic: "profile-document" (profile persona document format, admission rule and write policy) or "work-mode-feedback" (workModeComplaints rules). Omit topic to list the available topics.',
    parameters: Type.Object(
      {
        topic: Type.Optional(
          Type.Union([Type.Literal("profile-document"), Type.Literal("work-mode-feedback")]),
        ),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.investigation.readGuide(run, args),
  },
] as const satisfies readonly DreamToolDescriptor[];

const PROPOSAL_TOOLS = [
  {
    key: "proposeUpsert",
    name: "dream_propose_upsert",
    description:
      "Stage an upsert proposal (create or rewrite at the same scope/domain/name) in a transactional bundle.",
    parameters: Type.Object(
      {
        scope: MEMORY_SCOPE,
        domain: Type.Optional(Type.String()),
        category: MEMORY_CATEGORY,
        name: Type.String(),
        description: Type.String(),
        content: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.proposeUpsert(run, args),
  },
  {
    key: "proposeDelete",
    name: "dream_propose_delete",
    description:
      "Stage a delete proposal in a transactional bundle, e.g. for a duplicate or obsolete entry.",
    parameters: Type.Object(
      {
        scope: MEMORY_SCOPE,
        domain: Type.Optional(Type.String()),
        name: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.proposeDelete(run, args),
  },
  {
    key: "proposeMerge",
    name: "dream_propose_merge",
    description:
      "Stage a merge as one pending bundle: upsert at scope/domain/name and delete the entries in remove.",
    parameters: Type.Object(
      {
        scope: MEMORY_SCOPE,
        domain: Type.Optional(Type.String()),
        category: MEMORY_CATEGORY,
        name: Type.String(),
        description: Type.String(),
        content: Type.String(),
        remove: Type.Array(Type.String()),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.proposeMerge(run, args),
  },
  {
    key: "proposeMove",
    name: "dream_propose_move",
    description:
      "Stage a move as one pending bundle: delete the source plus upsert at the target; omitted target fields default to source.",
    parameters: Type.Object(
      {
        fromScope: MEMORY_SCOPE,
        fromDomain: Type.Optional(Type.String()),
        name: Type.String(),
        toScope: MEMORY_SCOPE,
        toDomain: Type.Optional(Type.String()),
        category: Type.Optional(MEMORY_CATEGORY),
        description: Type.Optional(Type.String()),
        content: Type.Optional(Type.String()),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.proposeMove(run, args),
  },
  {
    key: "proposeCreateDomain",
    name: "dream_propose_create_domain",
    description:
      "Stage a pending proposal to create a shared domain, activated for this project on confirmation. Group entries for the new domain in the same bundle.",
    parameters: Type.Object(
      {
        name: Type.String(),
        description: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.proposeCreateDomain(run, args),
  },
  {
    key: "proposeUpdateDomain",
    name: "dream_propose_update_domain",
    description: "Stage a pending proposal to update an existing shared domain description.",
    parameters: Type.Object(
      {
        name: Type.String(),
        description: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.proposeUpdateDomain(run, args),
  },
  {
    key: "withdrawProposal",
    name: "dream_withdraw_proposal",
    description:
      "Withdraw a whole dream-owned proposal by staged bundle name or pending bundle id (ids = several). Optional reason is the decision note.",
    parameters: Type.Object(
      {
        bundle: Type.Optional(Type.String()),
        id: Type.Optional(Type.String()),
        ids: Type.Optional(Type.Array(Type.String())),
        reason: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.withdrawProposal(run, args),
  },
  {
    key: "dropOperation",
    name: "dream_drop_proposal_operation",
    description:
      "Drop one operation from a staged bundle by bundle name and 1-based index; persisted bundles untouched.",
    parameters: Type.Object(
      {
        bundle: Type.String(),
        index: Type.Number(),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.proposals.dropOperation(run, args),
  },
  {
    key: "validateProposal",
    name: "dream_validate_proposal",
    description:
      "Dry-run validate one staged bundle by name, or all when omitted: reports normalized execution order and refusal errors, including bundle conflicts. Applies nothing; unsafe text may record quarantine evidence.",
    parameters: Type.Object(
      {
        bundle: Type.Optional(Type.String()),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.validation.validateProposal(run, args),
  },
  {
    key: "finishDream",
    name: "dream_finish_dream",
    description:
      "Finish the run: persist every staged bundle as pending, record the final markdown report (<=8000 chars) and optional workModeComplaints, and return bundle ids.",
    parameters: Type.Object(
      {
        report: Type.String(),
        workModeComplaints: Type.Optional(Type.Array(Type.String())),
      },
      STRICT,
    ),
    invoke: (toolbox, run, args) => toolbox.finishing.finishDream(run, args),
  },
] as const satisfies readonly DreamToolDescriptor[];

function nameMap<const Definitions extends readonly DreamToolDescriptor[]>(
  definitions: Definitions,
): { readonly [Entry in Definitions[number] as Entry["key"]]: Entry["name"] } {
  const names: Record<string, string> = {};
  for (const descriptor of definitions) names[descriptor.key] = descriptor.name;
  return names as { readonly [Entry in Definitions[number] as Entry["key"]]: Entry["name"] };
}

/** Read-only investigation tool names derived from the descriptor table. */
export const DREAM_TOOL_NAMES = nameMap(INVESTIGATION_TOOLS);
/** Read-only investigation tool name list derived from the descriptor table. */
export const DREAM_TOOL_NAMES_LIST: readonly string[] = INVESTIGATION_TOOLS.map(
  (descriptor) => descriptor.name,
);

/** Pending-only proposal and finish tool names derived from the descriptor table. */
export const DREAM_PROPOSAL_TOOL_NAMES = nameMap(PROPOSAL_TOOLS);
/** Proposal and finish tool name list derived from the descriptor table. */
export const DREAM_PROPOSAL_TOOL_NAMES_LIST: readonly string[] = PROPOSAL_TOOLS.map(
  (descriptor) => descriptor.name,
);

/** Every dream tool descriptor in registration order. */
export const DREAM_TOOL_DEFINITIONS: readonly DreamToolDescriptor[] = [
  ...INVESTIGATION_TOOLS,
  ...PROPOSAL_TOOLS,
];
