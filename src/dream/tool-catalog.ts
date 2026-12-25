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

const MEMORY_SCOPE = Type.Union([
  Type.Literal("global"),
  Type.Literal("domain"),
  Type.Literal("profile"),
]);
const SEARCH_SCOPE = Type.Union([
  Type.Literal("global"),
  Type.Literal("profile"),
  Type.Literal("self"),
  Type.Literal("domain"),
]);
const MEMORY_CATEGORY = Type.Union(MEMORY_CATEGORIES.map((category) => Type.Literal(category)));
const PROVENANCE = Type.Union(PROVENANCE_LEVELS.map((level) => Type.Literal(level)));
const USAGE = Type.Union([Type.Literal("any"), Type.Literal("used"), Type.Literal("never")]);
const CAPTURE_SCOPE = Type.Union([Type.Literal("window"), Type.Literal("history")]);
const CAPTURE_STATUS = Type.Union([
  Type.Literal("all"),
  Type.Literal("active"),
  Type.Literal("archive"),
]);
const CAPTURE_KIND = Type.Union([
  Type.Literal("user"),
  Type.Literal("tool"),
  Type.Literal("assistant"),
]);
const CANDIDATE_STATUS = Type.Union([
  Type.Literal("all"),
  Type.Literal("pending"),
  Type.Literal("refused"),
  Type.Literal("rejected"),
  Type.Literal("quarantine"),
]);
const STRICT = { additionalProperties: false } as const;

const INVESTIGATION_TOOLS = [
  {
    key: "listDomains",
    name: "dream_list_domains",
    description:
      "List every defined shared domain with description, active/default/built-in/detected state, entry count and index usage. Read-only.",
    parameters: Type.Object({}, STRICT),
    invoke: (toolbox, run) => toolbox.investigation.listDomains(run),
  },
  {
    key: "projectContext",
    name: "dream_project_context",
    description:
      "Show the current dream project key and root, active domains, defined shared domains, configured character limits, scan-window boundary (record count, earliest/latest capture time and id, outside-window count), deterministic findings (duplicates, similar, never-used, stale, over-budget), capture totals, last dream checkpoint and last finished dream outcome/error. Read-only.",
    parameters: Type.Object({}, STRICT),
    invoke: (toolbox, run) => toolbox.investigation.projectContext(run),
  },
  {
    key: "searchMemories",
    name: "dream_search_memories",
    description:
      "Search accessible memory libraries read-only, filtered by scope, domain, category, provenance, usage and modified time, with keyword matching and pagination. Omit query and filters to page the memory library index. Returns metadata lines, not full bodies; call dream_read_memory for a body.",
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
      "Read one accessible memory entry by exact name and location (profile, global, self, or an active shared domain), returning full body and metadata. Read-only.",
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
      "Search the current project's T0 captures read-only by keyword, kind, session, tool name, tool path, time range and active/archive status, with pagination. Defaults to scope=window (this round's frozen scan window); pass scope=history for all recorded captures. Returns short previews; use dream_read_capture for full text.",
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
    description:
      "Read one T0 capture record in full by id, including records outside this round's scan window. Read-only.",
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
      "List provisional dream candidates (pending or refused), persisted proposal bundles (pending or refused, with summary and signature), recent sanitized user rejections and policy refusals (rejected/refused with signature, target, code and note), and quarantine records to avoid duplicate or previously rejected/refused proposals, with status filtering and pagination. Read-only.",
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
      "Find deterministic duplicate or near-duplicate memory clusters across accessible libraries by normalized name and CJK-bigram token overlap (Jaccard or containment, default threshold 0.5). Read-only.",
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
      "Report per-library entry counts, index usage, injection/read/list totals, never-used and stale entries, and domain coverage. Read-only.",
    parameters: Type.Object({}, STRICT),
    invoke: (toolbox, run) => toolbox.investigation.memoryStats(run),
  },
  {
    key: "searchDocs",
    name: "dream_search_docs",
    description:
      "Search the current project's README*.md, AGENTS.md and docs/**/*.md files (including ADRs) and the user's instruction files (agent AGENTS.md, its parent AGENTS.md and the extra context directory) read-only by keyword, with paginated line hits. This tool does not read the LLM wiki vault; check it, repository docs and user instruction files before proposing documented facts.",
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
      "Read a project-root README*.md, AGENTS.md or docs/**/*.md file, or a user instruction file the search tool lists (absolute path under the agent instruction roots), read-only with line numbers and offset/limit paging. This tool does not read the LLM wiki vault.",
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
] as const satisfies readonly DreamToolDescriptor[];

const PROPOSAL_TOOLS = [
  {
    key: "proposeUpsert",
    name: "dream_propose_upsert",
    description:
      "Stage a pending upsert proposal in a transactional bundle: create a new entry or rewrite an existing entry with the same scope, domain and name. Only stages a pending candidate and preflight-validates it; never applies memory or config changes. Related operations share the same bundle name and summary. New entries must pass the new-session test and stay timeless: put the reusable rule or fact in name, description and content, keep dates, capture evidence, session narration and provenance out of those fields (provenance belongs only in reason), and skip logs, notes or timelines (those belong in llm-wiki).",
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
      "Stage a pending delete proposal in a transactional bundle, such as for a duplicate or obsolete entry. Only stages a pending candidate and preflight-validates it; never applies changes. Related operations share the same bundle name.",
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
      "Stage a merge as one pending bundle: write the merged entry at scope/domain/name and delete the existing entries named in remove. Use for duplicate or overlapping entries in the same library. Never applies changes.",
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
      "Stage a move as one pending bundle containing a delete of the source entry plus an upsert at the target location. Fields omitted on the target default to the source entry. Never applies changes.",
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
      "Stage a pending proposal to create a new shared domain definition and activate it for this project on confirmation. Never applies config changes directly; group entries for the new domain in the same bundle.",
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
    description:
      "Stage a pending proposal to update an existing shared domain description. Never applies config changes directly; user confirmation is the only apply path.",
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
      "Withdraw one whole dream-owned proposal: pass bundle=<staged bundle name> to drop a staged bundle before finish, or id=<pending bundle id> to withdraw a persisted pending bundle from an earlier round. Whole-bundle only (ids accepts an array of pending bundle ids to withdraw in one call); records the decision as withdrawn (distinct from user rejection or policy refusal) and never applies memory or config. Optional reason is stored as the decision note.",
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
      "Drop one operation out of a staged bundle by bundle name and 1-based index, leaving the rest of the bundle intact. Use before finishing instead of abandoning the whole bundle. Does not touch persisted bundles.",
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
      "Dry-run validate one staged bundle by name, or every staged bundle when bundle is omitted. Reports normalized execution order and actionable refusal errors, including existing-bundle conflicts; does not stage or apply bundles (unsafe text validation may record quarantine evidence).",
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
      "Finish the dream run: validate all staged bundles, persist them as pending transactional bundles, record the final report (and optional workModeComplaints about workflow friction for the user's plugin maintenance; never stored as memory), and return the bundle ids. Nothing is applied until the user confirms.",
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
