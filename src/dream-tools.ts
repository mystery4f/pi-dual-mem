/**
 * Thin pi registration adapter for the dream toolbox: tool schemas and
 * execute handlers only. Investigation, proposal, validation and finishing
 * behavior lives in src/dream/.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Extension, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import type { DreamToolRunState, DreamToolState } from "./dream/tool-state.js";
import { resolveDreamToolInvocation } from "./dream/tool-state.js";
import { DreamToolbox } from "./dream/toolbox.js";
import { DREAM_PROPOSAL_TOOL_NAMES, DREAM_TOOL_NAMES } from "./dream-prompt.js";

const UNAVAILABLE_DREAM_TOOL_MESSAGE = "Dream tools are unavailable outside an active dream run.";

function withInput(
  state: DreamToolState,
  invoke: (
    toolbox: DreamToolbox,
    run: DreamToolRunState,
    args: Record<string, unknown>,
  ) => Promise<ToolExecutionResult>,
): (args: Record<string, unknown>) => Promise<ToolExecutionResult> {
  return async (args: Record<string, unknown>) => {
    const active = resolveDreamToolInvocation(state);
    if (active === undefined) {
      return {
        output: [{ type: "text", text: UNAVAILABLE_DREAM_TOOL_MESSAGE }],
        isError: true,
      };
    }
    const toolbox = new DreamToolbox(
      state.proposals === undefined
        ? { input: active.input }
        : { input: active.input, proposals: state.proposals },
    );
    return invoke(toolbox, active.run, args);
  };
}

function tool(
  name: string,
  description: string,
  parameters: unknown,
  execute: (args: Record<string, unknown>) => Promise<ToolExecutionResult>,
): ToolRegistration {
  return {
    name,
    description,
    parameters,
    execute: execute as unknown as ToolRegistration["execute"],
  } as unknown as ToolRegistration;
}

/** Build the dream tool extension (read-only investigation and pending-only proposal tools). */
export function createDreamToolExtension(state: DreamToolState): {
  extension: Extension;
  tools: ToolRegistration[];
} {
  const tools: ToolRegistration[] = [
    tool(
      DREAM_TOOL_NAMES.listDomains,
      "List every defined shared domain with description, active/default/built-in/detected state, entry count and index usage. Read-only.",
      Type.Object({}),
      withInput(state, (toolbox, run) => toolbox.investigation.listDomains(run)),
    ),
    tool(
      DREAM_TOOL_NAMES.projectContext,
      "Show the current dream project key and root, active domains, defined shared domains, configured character limits, scan-window boundary (record count, earliest/latest capture time and id, outside-window count), deterministic findings (duplicates, similar, never-used, stale, over-budget), capture totals, last dream checkpoint and last finished dream outcome/error. Read-only.",
      Type.Object({}),
      withInput(state, (toolbox, run) => toolbox.investigation.projectContext(run)),
    ),
    tool(
      DREAM_TOOL_NAMES.searchMemories,
      "Search accessible memory libraries read-only, filtered by scope, domain, category, provenance, usage and modified time, with keyword matching and pagination. Omit query and filters to page the memory library index. Returns metadata lines, not full bodies; call dream_read_memory for a body.",
      Type.Object({
        scope: Type.Optional(Type.String()),
        domain: Type.Optional(Type.String()),
        category: Type.Optional(Type.String()),
        provenance: Type.Optional(Type.String()),
        usage: Type.Optional(Type.String()),
        query: Type.Optional(Type.String()),
        since: Type.Optional(Type.String()),
        before: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.searchMemories(run, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readMemory,
      "Read one accessible memory entry by exact name and location (profile, global, self, or an active shared domain), returning full body and metadata. Read-only.",
      Type.Object({ location: Type.String(), name: Type.String() }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.readMemory(run, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.searchCaptures,
      "Search the current project's T0 captures read-only by keyword, kind, session, tool name, tool path, time range and active/archive status, with pagination. Defaults to scope=window (this round's frozen scan window); pass scope=history for all recorded captures. Returns short previews; use dream_read_capture for full text.",
      Type.Object({
        scope: Type.Optional(Type.String()),
        query: Type.Optional(Type.String()),
        kind: Type.Optional(Type.String()),
        sessionId: Type.Optional(Type.String()),
        toolName: Type.Optional(Type.String()),
        path: Type.Optional(Type.String()),
        status: Type.Optional(Type.String()),
        since: Type.Optional(Type.String()),
        before: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.searchCaptures(run, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readCapture,
      "Read one T0 capture record in full by id, including records outside this round's scan window. Read-only.",
      Type.Object({ id: Type.String() }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.readCapture(run, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.listCandidates,
      "List provisional dream candidates (pending or refused), persisted proposal bundles (pending or refused, with summary and signature), recent sanitized user rejections and policy refusals (rejected/refused with signature, target, code and note), and quarantine records to avoid duplicate or previously rejected/refused proposals, with status filtering and pagination. Read-only.",
      Type.Object({
        status: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.listCandidates(run, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.findDuplicates,
      "Find deterministic duplicate or near-duplicate memory clusters across accessible libraries by normalized name and CJK-bigram token overlap (Jaccard or containment, default threshold 0.5). Read-only.",
      Type.Object({
        scope: Type.Optional(Type.String()),
        domain: Type.Optional(Type.String()),
        threshold: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.findDuplicates(run, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.memoryStats,
      "Report per-library entry counts, index usage, injection/read/list totals, never-used and stale entries, and domain coverage. Read-only.",
      Type.Object({}),
      withInput(state, (toolbox, run) => toolbox.investigation.memoryStats(run)),
    ),
    tool(
      DREAM_TOOL_NAMES.searchDocs,
      "Search the current project's README*.md, AGENTS.md and docs/**/*.md files (including ADRs) and the user's instruction files (agent AGENTS.md, its parent AGENTS.md and the extra context directory) read-only by keyword, with paginated line hits. This tool does not read the LLM wiki vault; check it, repository docs and user instruction files before proposing documented facts.",
      Type.Object({
        query: Type.String(),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.searchDocs(run, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readDoc,
      "Read a project-root README*.md, AGENTS.md or docs/**/*.md file, or a user instruction file the search tool lists (absolute path under the agent instruction roots), read-only with line numbers and offset/limit paging. This tool does not read the LLM wiki vault.",
      Type.Object({
        path: Type.String(),
        offset: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.investigation.readDoc(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert,
      "Stage a pending upsert proposal in a transactional bundle: create a new entry or rewrite an existing entry with the same scope, domain and name. Only stages a pending candidate and preflight-validates it; never applies memory or config changes. Related operations share the same bundle name and summary. New entries must pass the new-session test and stay timeless: put the reusable rule or fact in name, description and content, keep dates, capture evidence, session narration and provenance out of those fields (provenance belongs only in reason), and skip logs, notes or timelines (those belong in llm-wiki).",
      Type.Object({
        scope: Type.String(),
        domain: Type.Optional(Type.String()),
        category: Type.String(),
        name: Type.String(),
        description: Type.String(),
        content: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.proposeUpsert(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.proposeDelete,
      "Stage a pending delete proposal in a transactional bundle, such as for a duplicate or obsolete entry. Only stages a pending candidate and preflight-validates it; never applies changes. Related operations share the same bundle name.",
      Type.Object({
        scope: Type.String(),
        domain: Type.Optional(Type.String()),
        name: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.proposeDelete(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.proposeMerge,
      "Stage a merge as one pending bundle: write the merged entry at scope/domain/name and delete the existing entries named in remove. Use for duplicate or overlapping entries in the same library. Never applies changes.",
      Type.Object({
        scope: Type.String(),
        domain: Type.Optional(Type.String()),
        category: Type.String(),
        name: Type.String(),
        description: Type.String(),
        content: Type.String(),
        remove: Type.Array(Type.String()),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.proposeMerge(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.proposeMove,
      "Stage a move as one pending bundle containing a delete of the source entry plus an upsert at the target location. Fields omitted on the target default to the source entry. Never applies changes.",
      Type.Object({
        fromScope: Type.String(),
        fromDomain: Type.Optional(Type.String()),
        name: Type.String(),
        toScope: Type.String(),
        toDomain: Type.Optional(Type.String()),
        category: Type.Optional(Type.String()),
        description: Type.Optional(Type.String()),
        content: Type.Optional(Type.String()),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.proposeMove(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.proposeCreateDomain,
      "Stage a pending proposal to create a new shared domain definition and activate it for this project on confirmation. Never applies config changes directly; group entries for the new domain in the same bundle.",
      Type.Object({
        name: Type.String(),
        description: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.proposeCreateDomain(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.proposeUpdateDomain,
      "Stage a pending proposal to update an existing shared domain description. Never applies config changes directly; user confirmation is the only apply path.",
      Type.Object({
        name: Type.String(),
        description: Type.String(),
        reason: Type.Optional(Type.String()),
        bundle: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.proposeUpdateDomain(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal,
      "Withdraw one whole dream-owned proposal: pass bundle=<staged bundle name> to drop a staged bundle before finish, or id=<pending bundle id> to withdraw a persisted pending bundle from an earlier round. Whole-bundle only (ids accepts an array of pending bundle ids to withdraw in one call); records the decision as withdrawn (distinct from user rejection or policy refusal) and never applies memory or config. Optional reason is stored as the decision note.",
      Type.Object({
        bundle: Type.Optional(Type.String()),
        id: Type.Optional(Type.String()),
        ids: Type.Optional(Type.Array(Type.String())),
        reason: Type.Optional(Type.String()),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.withdrawProposal(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.dropOperation,
      "Drop one operation out of a staged bundle by bundle name and 1-based index, leaving the rest of the bundle intact. Use before finishing instead of abandoning the whole bundle. Does not touch persisted bundles.",
      Type.Object({
        bundle: Type.String(),
        index: Type.Number(),
      }),
      withInput(state, (toolbox, run, args) => toolbox.proposals.dropOperation(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.validateProposal,
      "Dry-run validate one staged bundle by name, or every staged bundle when bundle is omitted. Reports normalized execution order and actionable refusal errors, including existing-bundle conflicts; does not stage or apply bundles (unsafe text validation may record quarantine evidence).",
      Type.Object({ bundle: Type.Optional(Type.String()) }),
      withInput(state, (toolbox, run, args) => toolbox.validation.validateProposal(run, args)),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.finishDream,
      "Finish the dream run: validate all staged bundles, persist them as pending transactional bundles, record the final report (and optional workModeComplaints about workflow friction for the user's plugin maintenance; never stored as memory), and return the bundle ids. Nothing is applied until the user confirms.",
      Type.Object({
        report: Type.String(),
        workModeComplaints: Type.Optional(Type.Array(Type.String())),
      }),
      withInput(state, (toolbox, run, args) => toolbox.finishing.finishDream(run, args)),
    ),
  ];
  return {
    extension: { name: "pi-dual-mem-dream", tools },
    tools,
  };
}
