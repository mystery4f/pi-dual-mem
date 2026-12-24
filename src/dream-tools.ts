/**
 * Read-only dream investigation tools and the domain/context snapshot they
 * query. Tools are registered as a pi-durable extension for the dream
 * conversation; they never write memory, config, or durable state.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { Extension, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import {
  type BundleOperation,
  type BundleOperationInput,
  bundleSignature,
  type ProposalBundle,
} from "./bundle-store.js";
import type { CaptureRecord } from "./capture-store.js";
import { DEFAULT_CAPTURE_WINDOW } from "./config.js";
import { findUnsafeContent } from "./content-safety.js";
import {
  collectDocumentationSources,
  DOC_MAX_FILE_BYTES,
  type DocumentationSource,
  findDocumentedDuplicate,
  insideRoot,
} from "./documentation-duplicates.js";
import {
  clusterDuplicates,
  DREAM_DUPLICATE_MAX_CLUSTERS,
  DREAM_DUPLICATE_THRESHOLD,
} from "./dream-duplicates.js";
import { DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS } from "./dream-journal.js";
import {
  DREAM_MAX_REASON_CHARS,
  DREAM_MAX_REPORT_CHARS,
  DREAM_PROPOSAL_TOOL_NAMES,
  DREAM_STALE_DAYS,
  DREAM_TOOL_NAMES,
  type DreamDomainSnapshot,
  type DreamEntrySnapshot,
  type DreamLibrarySnapshot,
  describeScanWindow,
  renderDreamFindings,
} from "./dream-prompt.js";
import type { DreamProposalService } from "./dream-proposals.js";
import {
  DREAM_MAX_WORK_MODE_COMPLAINT_CHARS,
  DREAM_MAX_WORK_MODE_COMPLAINTS,
} from "./dream-run.js";
import type { DreamRunInput } from "./dream-validation.js";
import { PROFILE_DOCUMENT_NAME } from "./library-descriptions.js";

import { isMemoryCategory, MEMORY_CATEGORIES, type MemoryCategory } from "./memory.js";
import type { ProvisionalCandidate } from "./provisional-store.js";
import type { RejectionFeedback } from "./review-store.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const DOC_DEFAULT_LIMIT = 10;
const DOC_MAX_LIMIT = 20;
const DOC_READ_DEFAULT_LINES = 200;
const DOC_READ_MAX_LINES = 400;
const DOC_READ_MAX_CHARS = 40_000;

const DEFAULT_DUPLICATE_THRESHOLD = DREAM_DUPLICATE_THRESHOLD;
const MAX_DUPLICATE_CLUSTERS = DREAM_DUPLICATE_MAX_CLUSTERS;
const STALE_MS = DREAM_STALE_DAYS * 24 * 60 * 60 * 1_000;
/** Cumulative character budget for read-only tool results in one dream run. */
export const DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS = 32_000;
export const MIN_DREAM_TOOL_RESULT_BUDGET_CHARS = 2_000;
export const MAX_DREAM_TOOL_RESULT_BUDGET_CHARS = 64_000;

const PROPOSAL_TOOL_OPTIONS = {
  budgeted: false,
  chargeArgs: true,
  accountResult: true,
} as const;

/**
 * Estimate a safe cumulative tool-result budget from the model context window.
 * Prompt size is intentionally counted as characters, matching the conservative
 * context-window check in dream.ts, so small-window models never overflow.
 */
export function computeDreamToolResultBudget(contextWindow?: number, promptChars = 0): number {
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS;
  }
  const availableTokens = contextWindow - promptChars - DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS;
  if (!Number.isFinite(availableTokens)) return DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS;
  const availableChars = Math.floor(Math.max(0, availableTokens) * 4);
  return Math.max(
    MIN_DREAM_TOOL_RESULT_BUDGET_CHARS,
    Math.min(MAX_DREAM_TOOL_RESULT_BUDGET_CHARS, availableChars),
  );
}

interface StagedProposalGroup {
  readonly key: string;
  summary: string;
  reason?: string;
  readonly operations: BundleOperationInput[];
}

interface FinishedDreamRun {
  readonly report: string;
  readonly bundles: readonly ProposalBundle[];
  readonly workModeComplaints: readonly string[];
}

/** Per-run mutable tool state: staged proposal bundles, result budget and finish result. */
export interface DreamToolRunState {
  readonly input: DreamRunInput;
  readonly groups: Map<string, StagedProposalGroup>;
  readonly groupOrder: string[];
  nextGroupNumber: number;
  remainingChars: number;
  finished?: FinishedDreamRun;
}

/** Mutable per-run view the tools read; set before each dream executor run. */
export interface DreamToolState {
  current?: DreamRunInput;
  proposals?: DreamProposalService;
  toolResultBudgetChars?: number;
  run?: DreamToolRunState;
}

/** Set the active dream run and reset per-run tool state before the agent starts. */
export function beginDreamToolRun(
  state: DreamToolState,
  input: DreamRunInput,
  toolResultBudgetChars = DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS,
): void {
  state.current = input;
  state.toolResultBudgetChars = toolResultBudgetChars;
  state.run = undefined;
}

/** Return the finished report/bundles once, when dream_finish_dream succeeded. */
export function getFinishedDreamResult(
  state: DreamToolState,
  input: DreamRunInput,
):
  | {
      readonly report: string;
      readonly proposalBundles: readonly ProposalBundle[];
      readonly workModeComplaints?: readonly string[];
    }
  | undefined {
  const run = state.run;
  if (run === undefined || run.input !== input || run.finished === undefined) return undefined;
  return {
    report: run.finished.report,
    proposalBundles: run.finished.bundles,
    ...(run.finished.workModeComplaints.length === 0
      ? {}
      : { workModeComplaints: run.finished.workModeComplaints }),
  };
}

/** Return staged proposal bundle keys when the run is still open with unpersisted groups. */
export function getStagedDreamProposalKeys(
  state: DreamToolState,
  input: DreamRunInput,
): readonly string[] {
  const run = state.run;
  if (run === undefined || run.input !== input || run.finished !== undefined) return [];
  return [...run.groupOrder];
}

function ensureRun(state: DreamToolState, input: DreamRunInput): DreamToolRunState {
  if (state.run !== undefined && state.run.input === input) return state.run;
  const run: DreamToolRunState = {
    input,
    groups: new Map(),
    groupOrder: [],
    nextGroupNumber: 1,
    remainingChars: state.toolResultBudgetChars ?? DEFAULT_DREAM_TOOL_RESULT_BUDGET_CHARS,
  };
  state.run = run;
  return run;
}

function consumeResultBudget(run: DreamToolRunState, text: string): string {
  if (text.length <= run.remainingChars) {
    run.remainingChars -= text.length;
    return text;
  }
  const shown = Math.max(0, run.remainingChars);
  run.remainingChars = 0;
  const notice = `\n...[truncated: showed ${shown} of ${text.length} characters; tool-result budget exhausted. Stop investigating; stage proposals or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with the evidence you have.]`;
  if (shown === 0) {
    return `Dream tool-result budget exhausted before this result could be shown. Stop investigating; stage proposals or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with the evidence you have.`;
  }
  return `${text.slice(0, shown)}${notice}`;
}
type TextToolResult = ToolExecutionResult & { readonly isError?: boolean };

function textResult(
  text: string,
  isError = false,
  control?: ToolExecutionResult["control"],
): TextToolResult {
  return {
    output: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
    ...(control === undefined ? {} : { control }),
  };
}

function asTextBlock(message: string): string {
  return message;
}

function clampLimit(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

function clampOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function parseDateArg(value: unknown, label: string): number | undefined | { error: string } {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return { error: `${label} must be an ISO date string` };
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return { error: `${label} is not a valid date: ${value}` };
  return parsed;
}

function parseThreshold(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_DUPLICATE_THRESHOLD;
  return Math.min(1, Math.max(0.1, value));
}

function selectedLibraries(
  input: DreamRunInput,
  scope: unknown,
  domain: unknown,
): readonly DreamLibrarySnapshot[] {
  const domainName = typeof domain === "string" && domain.trim() !== "" ? domain.trim() : undefined;
  let libraries = input.libraries;
  if (scope === "global") libraries = libraries.filter((library) => library.location === "global");
  else if (scope === "profile")
    libraries = libraries.filter((library) => library.location === "profile");
  else if (scope === "self") libraries = libraries.filter((library) => library.location === "self");
  else if (scope === "domain") {
    if (domainName === undefined) return [];
    libraries = libraries.filter((library) => library.location === domainName);
  }
  if (domainName !== undefined && scope !== "domain") {
    libraries = libraries.filter((library) => library.location === domainName);
  }
  return libraries;
}

function entryUsage(entry: DreamEntrySnapshot): { used: boolean; stale: boolean; now: number } {
  const now = Date.now();
  const used = entry.injections > 0 || entry.reads > 0 || entry.lists > 0;
  let stale = false;
  if (entry.lastUsedAt !== undefined) {
    const usedAt = Date.parse(entry.lastUsedAt);
    if (Number.isFinite(usedAt) && now - usedAt > STALE_MS) stale = true;
  }
  return { used, stale, now };
}

function domainLabel(location: string): string {
  return location === "global" || location === "self" || location === "profile"
    ? location
    : `domain ${location}`;
}

function domainDefaults(input: DreamRunInput): {
  description: number;
  body: number;
  index: number;
  injection: number;
} {
  return {
    description: input.descriptionLimit ?? 200,
    body: input.bodyLimit ?? 4_000,
    index: input.indexCharLimit ?? 4_000,
    injection: input.injectionCharLimit ?? 24_000,
  };
}

function searchMemories(input: DreamRunInput, args: Record<string, unknown>) {
  const libraries = selectedLibraries(input, args.scope, args.domain);
  if (libraries.length === 0) {
    return textResult(
      typeof args.domain === "string" && args.domain.trim() !== ""
        ? `No accessible library for domain "${args.domain.trim()}". Use dream_list_domains to see defined domains and dream_project_context for active ones.`
        : "No accessible memory libraries.",
      true,
    );
  }
  const query =
    typeof args.query === "string" && args.query.trim() !== ""
      ? args.query.trim().toLowerCase()
      : undefined;
  const category = typeof args.category === "string" ? args.category : undefined;
  const provenance = typeof args.provenance === "string" ? args.provenance : undefined;
  const usage = typeof args.usage === "string" ? args.usage : "any";
  const since = parseDateArg(args.since, "since");
  const before = parseDateArg(args.before, "before");
  if (typeof since === "object" || typeof before === "object") {
    return textResult(
      (typeof since === "object" ? since.error : (before as { error: string }).error) ??
        "invalid date filter",
      true,
    );
  }
  const limit = clampLimit(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
  const offset = clampOffset(args.offset);
  const matches: { library: DreamLibrarySnapshot; entry: DreamEntrySnapshot }[] = [];
  for (const library of libraries) {
    for (const entry of library.entries) {
      if (category !== undefined && entry.category !== category) continue;
      if (provenance !== undefined && entry.provenance !== provenance) continue;
      const usageInfo = entryUsage(entry);
      if (usage === "used" && !usageInfo.used) continue;
      if (usage === "never" && usageInfo.used) continue;
      if (since !== undefined || before !== undefined) {
        const stamp = Date.parse(entry.modifiedAt ?? entry.createdAt ?? "");
        if (!Number.isFinite(stamp)) continue;
        if (since !== undefined && stamp < (since as number)) continue;
        if (before !== undefined && stamp > (before as number)) continue;
      }
      if (query !== undefined) {
        const haystack = `${entry.name}\n${entry.description}\n${entry.body}`.toLowerCase();
        if (!query.split(/\s+/).every((term) => haystack.includes(term))) continue;
      }
      matches.push({ library, entry });
    }
  }
  matches.sort(
    (left, right) =>
      left.library.location.localeCompare(right.library.location) ||
      left.entry.name.localeCompare(right.entry.name),
  );
  const page = matches.slice(offset, offset + limit);
  const lines = [
    `memory matches: total=${matches.length} offset=${offset} limit=${limit} returned=${page.length}`,
    ...page.map(({ library, entry }) => {
      const usageInfo = entryUsage(entry);
      return `- [${domainLabel(library.location)}] ${entry.name} (category=${entry.category}, provenance=${entry.provenance}, usage=${entry.injections + entry.reads + entry.lists}${usageInfo.used ? "" : ", never used"}${usageInfo.stale ? ", stale" : ""}, modified=${entry.modifiedAt ?? entry.createdAt ?? "unknown"}): ${entry.description}`;
    }),
  ];
  if (matches.length === 0) lines.push("(no matching entries)");
  return textResult(lines.join("\n"));
}

function readMemory(input: DreamRunInput, args: Record<string, unknown>) {
  const location = typeof args.location === "string" ? args.location.trim() : "";
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (location === "" || name === "") {
    return textResult("dream_read_memory requires location and name.", true);
  }
  const library = input.libraries.find((candidate) => candidate.location === location);
  if (library === undefined) {
    return textResult(
      `Location "${location}" is not an accessible library for this dream. Use dream_list_domains or dream_project_context to see accessible libraries.`,
      true,
    );
  }
  const entry = library.entries.find((candidate) => candidate.name === name);
  if (entry === undefined) {
    const suggestions = library.entries
      .filter((candidate) => candidate.name.toLowerCase().includes(name.toLowerCase()))
      .slice(0, 5)
      .map((candidate) => candidate.name);
    return textResult(
      `No entry named "${name}" in ${domainLabel(location)}.${suggestions.length > 0 ? ` Similar names: ${suggestions.join(", ")}` : ""}`,
      true,
    );
  }
  const usageInfo = entryUsage(entry);
  return textResult(
    [
      `name: ${entry.name}`,
      `location: ${location} (${domainLabel(entry.location)})`,
      `category: ${entry.category}`,
      `provenance: ${entry.provenance}`,
      `description: ${entry.description}`,
      `createdAt: ${entry.createdAt ?? "unknown"}`,
      `modifiedAt: ${entry.modifiedAt ?? "unknown"}`,
      `usage: injections=${entry.injections} reads=${entry.reads} lists=${entry.lists} lastUsedAt=${entry.lastUsedAt ?? "never"}${usageInfo.stale ? " (stale)" : ""}`,
      "body:",
      entry.body,
    ].join("\n"),
  );
}

function searchCaptures(input: DreamRunInput, args: Record<string, unknown>) {
  const rawScope = typeof args.scope === "string" ? args.scope.trim() : "";
  const scope = rawScope === "" ? "window" : rawScope;
  if (scope !== "window" && scope !== "history") {
    return textResult(
      `Invalid scope "${rawScope}". Use scope=window (default, frozen scan window) or scope=history (all recorded captures).`,
      true,
    );
  }
  const query =
    typeof args.query === "string" && args.query.trim() !== ""
      ? args.query.trim().toLowerCase()
      : undefined;
  const kind = typeof args.kind === "string" ? args.kind : undefined;
  const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
  const toolName = typeof args.toolName === "string" ? args.toolName : undefined;
  const path = typeof args.path === "string" ? args.path.toLowerCase() : undefined;
  const status = typeof args.status === "string" ? args.status : "all";
  const since = parseDateArg(args.since, "since");
  const before = parseDateArg(args.before, "before");
  if (typeof since === "object" || typeof before === "object") {
    return textResult(
      (typeof since === "object" ? since.error : (before as { error: string }).error) ??
        "invalid date filter",
      true,
    );
  }
  const limit = clampLimit(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
  const offset = clampOffset(args.offset);
  const activeIds = input.activeCaptureIds;
  const matches: { record: CaptureRecord; archived: boolean }[] = [];
  for (const record of input.history) {
    const archived = activeIds === undefined ? false : !activeIds.has(record.id);
    if (scope === "window" && !input.windowIds.has(record.id)) continue;
    if (status === "active" && archived) continue;
    if (status === "archive" && !archived) continue;
    if (kind !== undefined && record.kind !== kind) continue;
    if (sessionId !== undefined && record.sessionId !== sessionId) continue;
    if (record.createdAt) {
      const stamp = Date.parse(record.createdAt);
      if (since !== undefined && stamp < (since as number)) continue;
      if (before !== undefined && stamp > (before as number)) continue;
    }
    if (toolName !== undefined && record.tool?.name !== toolName) continue;
    if (path !== undefined && !(record.tool?.path ?? "").toLowerCase().includes(path)) continue;
    if (query !== undefined) {
      const haystack = [
        record.text ?? "",
        record.thinking ?? "",
        record.tool?.name ?? "",
        record.tool?.path ?? "",
        record.tool?.target ?? "",
        record.tool?.error ?? "",
      ]
        .join("\n")
        .toLowerCase();
      if (!query.split(/\s+/).every((term) => haystack.includes(term))) continue;
    }
    matches.push({ record, archived });
  }
  matches.sort(
    (left, right) =>
      left.record.createdAt.localeCompare(right.record.createdAt) ||
      left.record.id.localeCompare(right.record.id),
  );
  const page = matches.slice(offset, offset + limit);
  const lines = [
    `capture matches: scope=${scope}${scope === "window" ? ` (frozen scan window: ${input.window.length} records)` : " (all active and archived captures)"} total=${matches.length} offset=${offset} limit=${limit} returned=${page.length}`,
    ...page.map(({ record, archived }) => {
      const detail =
        record.kind === "tool"
          ? `tool=${record.tool?.name ?? "unknown"} outcome=${record.tool?.outcome ?? "unknown"}${record.tool?.path === undefined ? "" : ` path=${record.tool.path}`}${record.tool?.error === undefined ? "" : ` error=${record.tool.error}`}`
          : (() => {
              const text = (record.text ?? record.thinking ?? "")
                .replace(/\s+/g, " ")
                .slice(0, 200);
              return `text=${JSON.stringify(text)}${(record.text ?? record.thinking ?? "").length > 200 ? " (truncated)" : ""}`;
            })();
      return `- ${record.id} [${archived ? "archive" : "active"}] ${record.createdAt} kind=${record.kind} session=${record.sessionId} ${detail}`;
    }),
  ];
  if (matches.length === 0) lines.push("(no matching captures)");
  return textResult(lines.join("\n"));
}

function readCapture(input: DreamRunInput, args: Record<string, unknown>) {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (id === "") return textResult("dream_read_capture requires an id.", true);
  const record = input.history.find((candidate) => candidate.id === id);
  if (record === undefined) {
    return textResult(
      `Unknown capture id "${id}" in this project's history. Use dream_search_captures to find ids.`,
      true,
    );
  }
  const archived =
    input.activeCaptureIds === undefined ? false : !input.activeCaptureIds.has(record.id);
  return textResult(
    [
      `id: ${record.id}`,
      `status: ${archived ? "archive" : "active"}`,
      `kind: ${record.kind}`,
      `createdAt: ${record.createdAt}`,
      `sessionId: ${record.sessionId}`,
      `root: ${record.root}`,
      `cwd: ${record.cwd}`,
      ...(record.text === undefined ? [] : [`text: ${record.text}`]),
      ...(record.thinking === undefined ? [] : [`thinking: ${record.thinking}`]),
      ...(record.tool === undefined ? [] : [`tool: ${JSON.stringify(record.tool)}`]),
    ].join("\n"),
  );
}

function listCandidates(input: DreamRunInput, args: Record<string, unknown>) {
  const status = typeof args.status === "string" ? args.status : "all";
  const limit = clampLimit(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
  const offset = clampOffset(args.offset);
  const candidates: readonly ProvisionalCandidate[] = input.candidates ?? input.candidateSummaries;
  const bundles = input.proposalBundles ?? [];
  const rows: string[] = [];
  if (status === "all" || status === "pending" || status === "refused" || status === "rejected") {
    for (const candidate of candidates) {
      if (status !== "all" && candidate.status !== status) continue;
      const target =
        candidate.scope === "global" || candidate.scope === "profile"
          ? candidate.scope
          : domainLabel(candidate.domain ?? "self");
      rows.push(
        `- ${candidate.id} [${candidate.status}] action=${candidate.action} target=${target}${candidate.category === undefined ? "" : ` category=${candidate.category}`} name=${JSON.stringify(candidate.name)} description=${JSON.stringify(candidate.description)}${candidate.reason === undefined ? "" : ` reason=${JSON.stringify(candidate.reason)}`} updated=${candidate.updatedAt}`,
      );
    }
    for (const bundle of bundles) {
      if (bundle.status === "withdrawn") continue;
      if (status !== "all" && bundle.status !== status) continue;
      const signature = bundleSignature(bundle.projectKey, bundle.summary, bundle.operations);
      rows.push(
        [
          `- ${bundle.id} [${bundle.status} bundle] signature=${signature} summary=${JSON.stringify(bundle.summary)} operations=${bundle.operations.length}${bundle.reason === undefined ? "" : ` reason=${JSON.stringify(bundle.reason)}`} updated=${bundle.updatedAt}`,
          ...bundle.operations.map(compactOperationRow),
        ].join("\n"),
      );
    }
  }
  if (status === "all" || status === "rejected" || status === "refused") {
    for (const rejection of input.recentRejections ?? []) {
      if (status !== "all" && rejection.outcome !== status) continue;
      const operations = rejection.operations
        .map((operation) => `${operation.action} ${operation.domain}:${operation.target}`)
        .join("; ");
      rows.push(
        `- ${rejection.id} [${rejection.outcome === "rejected" ? "rejected by user" : "refused by policy"}] signature=${rejection.signature} action=${rejection.action} target=${rejection.target} domain=${rejection.domain} operations=${JSON.stringify(operations)}${rejection.code === undefined ? "" : ` code=${rejection.code}`}${rejection.note === undefined ? "" : ` note=${JSON.stringify(rejection.note)}`} at=${rejection.at}`,
      );
    }
  }
  if ((status === "all" || status === "quarantine") && input.quarantine !== undefined) {
    for (const record of input.quarantine) {
      rows.push(
        `- ${record.id} [quarantined] source=${record.source} rule=${record.rule} preview=${JSON.stringify(record.preview)} created=${record.createdAt}`,
      );
    }
  }
  const page = rows.slice(offset, offset + limit);
  const lines = [
    `candidates: total=${rows.length} offset=${offset} limit=${limit} returned=${page.length}`,
    ...page,
  ];
  if (rows.length === 0) lines.push("(no candidates)");
  return textResult(lines.join("\n"));
}

/** Maximum length of one compact bundle-operation summary line. */
export const DREAM_OPERATION_ROW_MAX_CHARS = 200;

function compactOperationField(text: string, maxChars: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= maxChars ? oneLine : `${oneLine.slice(0, Math.max(0, maxChars - 1))}…`;
}

/**
 * One bounded summary line per bundle operation for dream_list_candidates:
 * action, target, category, name and description, never a long JSON dump.
 */
export function compactOperationRow(operation: BundleOperation): string {
  const isDomain = operation.action === "create_domain" || operation.action === "update_domain";
  const location =
    operation.action === "create_domain" || operation.action === "update_domain"
      ? operation.name
      : operation.scope === "global" || operation.scope === "profile"
        ? operation.scope
        : domainLabel(operation.domain ?? "self");
  const target = isDomain ? location : `${location}:${operation.name}`;
  const category =
    "category" in operation
      ? ` category=${compactOperationField(String(operation.category), 20)}`
      : "";
  const description =
    "description" in operation && operation.description !== undefined
      ? ` description=${JSON.stringify(compactOperationField(operation.description, 60))}`
      : "";
  const line = `  - action=${operation.action} target=${compactOperationField(target, 60)}${category} name=${JSON.stringify(compactOperationField(operation.name, 60))}${description}`;
  return line.length <= DREAM_OPERATION_ROW_MAX_CHARS
    ? line
    : `${line.slice(0, DREAM_OPERATION_ROW_MAX_CHARS - 1)}…`;
}

function findDuplicates(input: DreamRunInput, args: Record<string, unknown>) {
  const libraries = selectedLibraries(input, args.scope, args.domain);
  const entries = libraries.flatMap((library) =>
    library.entries.map((entry) => ({ library, entry })),
  );
  const threshold = parseThreshold(args.threshold);
  const limit = clampLimit(args.limit, MAX_DUPLICATE_CLUSTERS, MAX_DUPLICATE_CLUSTERS);
  const clusters = clusterDuplicates(
    entries.map((item) => item.entry),
    threshold,
  );
  const formatted = clusters
    .map((cluster) => {
      const members = cluster.members
        .map((index) => entries[index])
        .filter(
          (
            value,
          ): value is {
            library: DreamLibrarySnapshot;
            entry: DreamEntrySnapshot;
          } => value !== undefined,
        );
      const memberLines = members
        .map(({ library, entry }) => `${domainLabel(library.location)}: ${entry.name}`)
        .sort();
      const edgeLines = cluster.edges.flatMap((edge) => {
        const left = entries[edge.a];
        const right = entries[edge.b];
        if (left === undefined || right === undefined) return [];
        const similarity = Math.round(edge.similarity * 100) / 100;
        return [
          `  - ${domainLabel(left.library.location)}: ${left.entry.name} ~ ${domainLabel(right.library.location)}: ${right.entry.name} ~ ${similarity} (${edge.reason})`,
        ];
      });
      return {
        sortKey: members
          .map(({ library, entry }) => `${library.location}:${entry.name}`)
          .sort()
          .join("|"),
        lines: [
          `- cluster (size=${members.length}, max similarity=${Math.round(cluster.maxSimilarity * 100) / 100}): ${memberLines.join("; ")}`,
          ...edgeLines,
        ],
      };
    })
    .sort((left, right) => left.sortKey.localeCompare(right.sortKey))
    .slice(0, limit);
  const lines = [
    `duplicate clusters: total=${clusters.length} returned=${formatted.length} threshold=${threshold}`,
    ...formatted.flatMap((cluster) => cluster.lines),
  ];
  if (clusters.length === 0) lines.push("(no duplicate clusters at this threshold)");
  return textResult(lines.join("\n"));
}

function memoryStats(input: DreamRunInput) {
  const lines = ["memory stats:"];
  for (const library of input.libraries) {
    let injections = 0;
    let reads = 0;
    let lists = 0;
    let neverUsed = 0;
    let stale = 0;
    const byCategory = new Map<string, number>();
    const byProvenance = new Map<string, number>();
    for (const entry of library.entries) {
      injections += entry.injections;
      reads += entry.reads;
      lists += entry.lists;
      const usageInfo = entryUsage(entry);
      if (!usageInfo.used) neverUsed += 1;
      if (usageInfo.stale) stale += 1;
      byCategory.set(entry.category, (byCategory.get(entry.category) ?? 0) + 1);
      byProvenance.set(entry.provenance, (byProvenance.get(entry.provenance) ?? 0) + 1);
    }
    const percent =
      library.indexLimit > 0 ? Math.round((library.indexUsage / library.indexLimit) * 100) : 0;
    lines.push(
      `- ${domainLabel(library.location)}: entries=${library.entries.length}, index=${library.indexUsage}/${library.indexLimit} (${percent}%), injections=${injections}, reads=${reads}, lists=${lists}, neverUsed=${neverUsed}, stale=${stale}, categories=${JSON.stringify(Object.fromEntries([...byCategory.entries()].sort()))}, provenance=${JSON.stringify(Object.fromEntries([...byProvenance.entries()].sort()))}`,
    );
  }
  if (input.libraries.length === 0) lines.push("- (no accessible memory libraries)");
  const catalog = input.domainCatalog ?? [];
  if (catalog.length > 0) {
    const active = catalog.filter((domain) => domain.active).length;
    const totalEntries = catalog.reduce((sum, domain) => sum + domain.entries, 0);
    lines.push(
      `- domain coverage: defined=${catalog.length}, active=${active}, inactive=${catalog.length - active}, sharedEntries=${totalEntries}`,
    );
    const unusedDomains = catalog
      .filter((domain) => domain.entries === 0)
      .map((domain) => domain.name);
    if (unusedDomains.length > 0) lines.push(`- empty domains: ${unusedDomains.join(", ")}`);
  } else {
    lines.push("- domain coverage: domain catalog unavailable");
  }
  return textResult(lines.join("\n"));
}

function listDomains(input: DreamRunInput) {
  const limits = domainDefaults(input);
  const catalog: readonly DreamDomainSnapshot[] =
    input.domainCatalog ??
    input.definedDomains.map((name) => ({
      name,
      active: input.activeDomains.includes(name),
      default: false,
      builtIn: false,
      entries: 0,
      indexUsage: 0,
      indexLimit: limits.index,
    }));
  const lines = [
    `shared domains defined: ${catalog.length} (active in this project: ${input.activeDomains.length})`,
    ...catalog.map((domain) => {
      const flags = [
        domain.active ? "active" : "inactive",
        ...(domain.default ? ["default"] : []),
        ...(domain.builtIn ? ["built-in"] : []),
        ...(domain.detected === true
          ? [`detected${domain.detectedReason === undefined ? "" : `: ${domain.detectedReason}`}`]
          : []),
        ...(domain.configuredDetector === undefined
          ? []
          : [`configured detector: ${domain.configuredDetector}`]),
      ].join(", ");
      return `- ${domain.name} [${flags}] entries=${domain.entries} index=${domain.indexUsage}/${domain.indexLimit}${domain.description === undefined ? "" : ` — ${domain.description}`}${domain.error === undefined ? "" : ` (unreadable: ${domain.error})`}`;
    }),
  ];
  if (catalog.length === 0) lines.push("- (no shared domains defined)");
  lines.push(
    `budget: indexLimit=${limits.index}, descriptionLimit=${limits.description}, bodyLimit=${limits.body}, injectionLimit=${limits.injection} characters`,
  );
  lines.push(
    `Inactive domains cannot receive entries in this round; only active shared domains are writable proposal targets (active: ${input.activeDomains.length === 0 ? "(none)" : input.activeDomains.join(", ")}). Defined inactive domains may only be proposed as pending later.`,
  );
  return textResult(lines.join("\n"));
}

function formatLastDream(input: DreamRunInput): string {
  const last = input.lastDream;
  if (last === undefined) return "none";
  const parts = [last.outcome];
  if (last.finishedAt !== undefined) parts.push(`at ${last.finishedAt}`);
  if (last.model !== undefined) parts.push(`model=${last.model}`);
  if (last.reportPath !== undefined) parts.push(`report=${last.reportPath}`);
  if (last.error !== undefined) parts.push(`error=${last.error}`);
  return parts.join(" · ");
}

function projectContext(input: DreamRunInput) {
  const limits = domainDefaults(input);
  const lastCapture = input.history.at(-1);
  const checkpoint = input.checkpoint;
  const findings = renderDreamFindings(input.findings);
  const scanWindow = describeScanWindow(
    input.window,
    input.captureWindow ?? DEFAULT_CAPTURE_WINDOW,
    input.outsideWindow,
  );
  const lines = [
    `projectKey: ${input.projectKey}`,
    `projectRoot: ${input.projectRoot}`,
    `activeDomains: ${input.activeDomains.length === 0 ? "(none)" : input.activeDomains.join(", ")}`,
    `definedSharedDomains: ${(input.domainCatalog ?? []).map((domain) => domain.name).join(", ") || "(none)"}`,
    `limits: description=${limits.description}, body=${limits.body}, index=${limits.index}, injection=${limits.injection}`,
    `scanWindowBoundary: ${scanWindow}`,
    `captures: totalRecorded=${input.history.length}, scanWindow=${input.window.length}, outsideWindow=${input.outsideWindow}, active=${input.activeCaptureIds?.size ?? "unknown"}, lastCaptureAt=${lastCapture?.createdAt ?? "(none)"}`,
    `deterministicFindings:${findings.length === 0 ? " (none)" : ""}`,
    ...findings,
    `dreamCheckpoint: rounds=${checkpoint.rounds}, lastSuccessAt=${checkpoint.lastSuccessAt ?? "(never)"}, updatedAt=${checkpoint.updatedAt}`,
    `candidatePool: ${input.candidates === undefined ? input.candidateSummaries.length : input.candidates.length} active candidate(s), ${input.proposalBundles?.length ?? 0} proposal bundle(s)${input.quarantine === undefined ? "" : `, ${input.quarantine.length} quarantine record(s)`}`,
    `lastDream: ${formatLastDream(input)}`,
  ];
  return textResult(lines.join("\n"));
}

async function searchDocs(input: DreamRunInput, args: Record<string, unknown>) {
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  if (query === "") return textResult("dream_search_docs requires a non-empty query.", true);
  const limit = clampLimit(args.limit, DOC_DEFAULT_LIMIT, DOC_MAX_LIMIT);
  const offset = clampOffset(args.offset);
  const sources = await collectDocumentationSources(input.projectRoot, input.agentDir);
  const terms = query.split(/\s+/).filter((term) => term.length > 0);
  const matches: { path: string; line: number; text: string }[] = [];
  for (const source of sources) {
    const info = await stat(source.file).catch(() => undefined);
    if (info === undefined || info.size > DOC_MAX_FILE_BYTES) continue;
    const content = await readFile(source.file, "utf8").catch(() => undefined);
    if (content === undefined) continue;
    const lines = content.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      const lowered = line.toLowerCase();
      if (!terms.every((term) => lowered.includes(term))) continue;
      matches.push({ path: source.path, line: index + 1, text: line.trim().slice(0, 300) });
    }
  }
  const page = matches.slice(offset, offset + limit);
  const lines = [
    `doc matches: total=${matches.length} offset=${offset} limit=${limit} returned=${page.length} (read-only: repository docs and user instruction files)`,
    ...page.map((match) => `- ${match.path}:${match.line}: ${match.text}`),
  ];
  if (matches.length === 0) lines.push("(no matching project docs or user instruction files)");
  return textResult(lines.join("\n"));
}

function refusedDocRead(requested: string, input: DreamRunInput): string {
  const instructionRoot = input.agentDir === undefined ? "(agentDir unavailable)" : input.agentDir;
  return `Refused path "${requested}". dream_read_doc reads only project-relative README*.md, AGENTS.md and docs/**/*.md, or absolute user instruction files under ${instructionRoot} (AGENTS.md, its parent AGENTS.md and the extra context directory loaded from settings.json, default context/).`;
}

async function readDoc(input: DreamRunInput, args: Record<string, unknown>) {
  const requested = typeof args.path === "string" ? args.path.trim() : "";
  if (requested === "")
    return textResult(
      "dream_read_doc requires a project-relative or instruction-file absolute path.",
      true,
    );
  const sources = await collectDocumentationSources(input.projectRoot, input.agentDir);
  let source: DocumentationSource | undefined;
  if (isAbsolute(requested)) {
    const candidate = resolve(requested);
    const info = await lstat(candidate).catch(() => undefined);
    if (info === undefined) {
      return textResult(`Document "${requested}" does not exist.`, true);
    }
    if (info.isSymbolicLink()) return textResult(refusedDocRead(requested, input), true);
    const real = await realpath(candidate).catch(() => undefined);
    if (real !== undefined) {
      source = sources.find((item) => item.kind === "instruction" && item.file === real);
    }
    if (source === undefined) return textResult(refusedDocRead(requested, input), true);
  } else {
    const rel = requested.split("\\").join("/");
    if (rel === "" || rel.startsWith("/") || rel.split("/").includes("..")) {
      return textResult(refusedDocRead(requested, input), true);
    }
    const root = await realpath(resolve(input.projectRoot)).catch(() => resolve(input.projectRoot));
    const candidate = resolve(root, rel);
    const info = await lstat(candidate).catch(() => undefined);
    if (info === undefined) {
      return textResult(
        `Document "${requested}" does not exist or is outside the project root.`,
        true,
      );
    }
    if (info.isSymbolicLink()) return textResult(refusedDocRead(requested, input), true);
    const real = await insideRoot(root, candidate);
    if (real === undefined) return textResult(refusedDocRead(requested, input), true);
    source = sources.find((item) => item.kind === "project" && item.file === real);
    if (source === undefined) return textResult(refusedDocRead(requested, input), true);
  }
  const actualPath = source.path;
  const info = await stat(source.file).catch(() => undefined);
  if (info === undefined || !info.isFile()) {
    return textResult(`Document "${actualPath}" is not a readable file.`, true);
  }
  if (info.size > DOC_MAX_FILE_BYTES) {
    return textResult(
      `Document "${actualPath}" is too large to read here (${info.size} bytes, limit ${DOC_MAX_FILE_BYTES}).`,
      true,
    );
  }
  const content = await readFile(source.file, "utf8").catch(() => undefined);
  if (content === undefined) return textResult(`Cannot read document "${actualPath}".`, true);
  const allLines = content.split(/\r?\n/);
  const offset =
    typeof args.offset === "number" && Number.isFinite(args.offset)
      ? Math.max(1, Math.floor(args.offset))
      : 1;
  if (offset > allLines.length) {
    return textResult(
      `document: ${actualPath} has ${allLines.length} line(s); offset ${offset} is past the end. Use offset 1-${allLines.length} or omit offset.`,
      true,
    );
  }
  const limit = clampLimit(args.limit, DOC_READ_DEFAULT_LINES, DOC_READ_MAX_LINES);
  const slice = allLines.slice(offset - 1, offset - 1 + limit);
  let text = slice.map((line, index) => `${offset + index}│${line}`).join("\n");
  if (text.length > DOC_READ_MAX_CHARS) {
    text = `${text.slice(0, DOC_READ_MAX_CHARS)}\n... (truncated at ${DOC_READ_MAX_CHARS} characters; narrow with offset/limit)`;
  }
  return textResult(
    `document: ${actualPath} (lines ${offset}-${offset + slice.length - 1} of ${allLines.length})\n${text}`,
  );
}

function resultText(result: string | ToolExecutionResult): { text: string; isError: boolean } {
  if (typeof result === "string") return { text: asTextBlock(result), isError: false };
  const blocks = Array.isArray(result.output) ? result.output : [];
  const text = blocks
    .map((block) =>
      typeof block === "object" && block !== null && block.type === "text"
        ? String((block as { text?: unknown }).text ?? "")
        : "",
    )
    .join("\n");
  return { text, isError: (result as TextToolResult).isError === true };
}

function withInput(
  state: DreamToolState,
  handler: (
    input: DreamRunInput,
    args: Record<string, unknown>,
    run: DreamToolRunState,
  ) => string | ToolExecutionResult | Promise<string | ToolExecutionResult>,
  options: {
    readonly budgeted?: boolean;
    readonly chargeArgs?: boolean;
    readonly accountResult?: boolean;
  } = {},
): (args: Record<string, unknown>) => Promise<ToolExecutionResult> {
  const budgeted = options.budgeted !== false;
  const chargeArgs = options.chargeArgs === true;
  const accountResult = options.accountResult === true;
  return async (args: Record<string, unknown>) => {
    const input = state.current;
    if (input === undefined) {
      return textResult("Dream tools are unavailable outside an active dream run.", true);
    }
    const run = ensureRun(state, input);
    if (chargeArgs) {
      const serialized = JSON.stringify(args) ?? "";
      if (serialized.length > 0) {
        run.remainingChars = Math.max(0, run.remainingChars - serialized.length);
      }
    }
    if (budgeted && run.remainingChars <= 0) {
      return textResult(
        `Dream tool-result budget exhausted. Stop investigating; stage proposals with the proposal tools or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with the evidence you have.`,
      );
    }
    try {
      const result = await handler(input, args, run);
      const { text, isError } = resultText(result);
      const control =
        typeof result === "object" && result !== null && "control" in result
          ? result.control
          : undefined;
      if (budgeted) return textResult(consumeResultBudget(run, text), isError, control);
      if (accountResult) run.remainingChars = Math.max(0, run.remainingChars - text.length);
      return textResult(text, isError, control);
    } catch (error) {
      return textResult(
        `Dream tool failed: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    }
  };
}

function isErrorBox(value: unknown): value is { error: string } {
  return typeof value === "object" && value !== null && "error" in value;
}

function requireTrimmedArg(value: unknown, label: string): string | { error: string } {
  if (typeof value !== "string" || value.trim() === "") {
    return { error: `${label} must be a non-empty string.` };
  }
  return value.trim();
}

function requireRawArg(value: unknown, label: string): string | { error: string } {
  if (typeof value !== "string" || value.trim() === "") {
    return { error: `${label} must be a non-empty string.` };
  }
  return value;
}

function optionalReasonArg(value: unknown, label: string): string | undefined | { error: string } {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return { error: `${label} reason must be a string when present.` };
  const reason = value.trim();
  if (reason === "") return undefined;
  if (reason.length > DREAM_MAX_REASON_CHARS) {
    return { error: `${label} reason must be <=${DREAM_MAX_REASON_CHARS} characters.` };
  }
  return reason;
}

function optionalBundleArg(value: unknown): string | undefined | { error: string } {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return { error: "bundle must be a string when present." };
  const bundle = value.trim();
  if (bundle === "") return undefined;
  if (bundle.length > 80 || /[\r\n]/.test(bundle)) {
    return { error: "bundle must be a single-line name of at most 80 characters." };
  }
  return bundle;
}

function optionalSummaryArg(value: unknown): string | undefined | { error: string } {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return { error: "summary must be a string when present." };
  const summary = value.trim();
  if (summary === "") return { error: "summary must be non-empty when provided." };
  if (summary.length > 500) return { error: "summary must be <=500 characters." };
  return summary;
}
function parseWorkModeComplaints(value: unknown): readonly string[] | { error: string } {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    return { error: "workModeComplaints must be an array of strings when present." };
  if (value.length > DREAM_MAX_WORK_MODE_COMPLAINTS) {
    return {
      error: `workModeComplaints must contain at most ${DREAM_MAX_WORK_MODE_COMPLAINTS} items.`,
    };
  }
  const complaints: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return { error: "workModeComplaints must contain only strings." };
    const text = item.replace(/\s+/g, " ").trim();
    if (text === "") return { error: "workModeComplaints items must be non-empty." };
    if (text.length > DREAM_MAX_WORK_MODE_COMPLAINT_CHARS) {
      return {
        error: `workModeComplaints items must be <=${DREAM_MAX_WORK_MODE_COMPLAINT_CHARS} characters.`,
      };
    }
    const unsafe = findUnsafeContent("workModeComplaints", text);
    if (unsafe !== undefined) return { error: unsafe };
    if (!complaints.includes(text)) complaints.push(text);
  }
  return complaints;
}

interface EntryScopeArgs {
  readonly scope: "global" | "domain" | "profile";
  readonly domain?: string;
  readonly location: string;
}

function readEntryScope(
  args: Record<string, unknown>,
  scopeKey: string,
  domainKey: string,
): EntryScopeArgs | { error: string } {
  const rawScope = args[scopeKey];
  if (rawScope !== "global" && rawScope !== "domain" && rawScope !== "profile") {
    return { error: `${scopeKey} must be "global", "domain", or "profile".` };
  }
  const scope: "global" | "domain" | "profile" = rawScope;
  const rawDomain = args[domainKey];
  if (rawDomain !== undefined && rawDomain !== null && typeof rawDomain !== "string") {
    return { error: `${domainKey} must be a string when present.` };
  }
  const trimmedDomain = typeof rawDomain === "string" ? rawDomain.trim() : "";
  if ((scope === "global" || scope === "profile") && trimmedDomain !== "") {
    return { error: `${scopeKey} "${scope}" must not set ${domainKey}.` };
  }
  if (scope === "domain" && (trimmedDomain === "global" || trimmedDomain === "profile")) {
    return {
      error: `${domainKey} "${trimmedDomain}" is reserved for a built-in library and cannot be targeted here.`,
    };
  }
  const domain =
    scope === "domain" && trimmedDomain !== "" && trimmedDomain !== "self"
      ? trimmedDomain
      : undefined;
  return {
    scope,
    ...(domain === undefined ? {} : { domain }),
    location: scope === "global" || scope === "profile" ? scope : (domain ?? "self"),
  };
}

function describeBundleOperation(operation: BundleOperation, index: number): string {
  const label = `#${index + 1}`;
  if (operation.action === "create_domain" || operation.action === "update_domain") {
    return `${label} ${operation.action} "${operation.name}"`;
  }
  const location =
    operation.scope === "global" || operation.scope === "profile"
      ? operation.scope
      : (operation.domain ?? "self");
  if (operation.action === "upsert") {
    return `${label} upsert ${location}:${operation.name} [${operation.category}]`;
  }
  return `${label} delete ${location}:${operation.name}`;
}

function proposalServiceError(): TextToolResult {
  return textResult(
    "Dream proposal tools are unavailable because the proposal backend is not configured for this run.",
    true,
  );
}

function findProposalBundleConflict(
  input: DreamRunInput,
  summary: string,
  operations: readonly BundleOperationInput[],
):
  | {
      readonly id: string;
      readonly status: string;
      readonly signature: string;
      readonly kind: "bundle" | "rejection";
    }
  | undefined {
  const signature = bundleSignature(input.projectKey, summary, operations);
  for (const bundle of input.proposalBundles ?? []) {
    if (bundle.projectKey !== input.projectKey) continue;
    const existing = bundleSignature(bundle.projectKey, bundle.summary, bundle.operations);
    if (existing === signature) {
      return { id: bundle.id, status: bundle.status, signature, kind: "bundle" };
    }
  }
  for (const rejection of (input.recentRejections ?? []) as readonly RejectionFeedback[]) {
    if (rejection.signature !== signature) continue;
    return { id: rejection.id, status: rejection.outcome, signature, kind: "rejection" };
  }
  return undefined;
}

function proposalBundleConflictReason(conflict: {
  readonly id: string;
  readonly status: string;
  readonly signature: string;
  readonly kind: "bundle" | "rejection";
}): string {
  const state =
    conflict.status === "refused"
      ? conflict.kind === "rejection"
        ? "was previously refused by policy"
        : "was previously refused"
      : conflict.status === "rejected"
        ? "was previously rejected by the user"
        : conflict.status === "withdrawn"
          ? "was previously withdrawn"
          : conflict.status === "applied"
            ? "was already applied"
            : "is already pending";
  return `it matches proposal "${conflict.id}" which ${state} (signature ${conflict.signature}); do not re-propose a rejected, refused or withdrawn proposal. Change the summary, operations, or their content, or inspect ${DREAM_TOOL_NAMES.listCandidates}`;
}

async function findDocumentedProposalDuplicate(
  projectRoot: string,
  operations: readonly BundleOperation[],
  agentDir?: string,
): Promise<string | undefined> {
  for (const [index, operation] of operations.entries()) {
    if (operation.action !== "upsert") continue;
    const duplicate = await findDocumentedDuplicate(projectRoot, {
      name: operation.name,
      ...(operation.description === undefined ? {} : { description: operation.description }),
      content: operation.content,
      ...(agentDir === undefined ? {} : { agentDir }),
    });
    if (duplicate === undefined) continue;
    return `Operation #${index + 1} duplicates documented content in ${duplicate.path}:${duplicate.line} (similarity ${duplicate.similarity.toFixed(2)}). Repository docs, user instruction files or the LLM wiki already state this fact; memory must not repeat documented content. Remove the proposal, or if it is already staged or pending, withdraw the whole bundle with ${DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal}.`;
  }
  return undefined;
}

async function documentedProposalFailure(
  input: DreamRunInput,
  operations: readonly BundleOperation[],
  context: { readonly mode: "stage" | "report"; readonly key: string },
): Promise<string | undefined> {
  const documented = await findDocumentedProposalDuplicate(
    input.projectRoot,
    operations,
    input.agentDir,
  );
  if (documented === undefined) return undefined;
  return context.mode === "stage"
    ? `Proposal refused [E_INVALID] in bundle "${context.key}": ${documented} Nothing was staged.`
    : `[E_INVALID] bundle "${context.key}": ${documented}`;
}

function revertStagedGroup(
  run: DreamToolRunState,
  group: StagedProposalGroup,
  created: boolean,
  operationCount: number,
  previousSummary: string | undefined,
  previousReason: string | undefined,
): void {
  if (created) {
    run.groups.delete(group.key);
    const index = run.groupOrder.indexOf(group.key);
    if (index >= 0) run.groupOrder.splice(index, 1);
    return;
  }
  group.operations.splice(group.operations.length - operationCount, operationCount);
  if (previousSummary !== undefined) group.summary = previousSummary;
  if (previousReason === undefined) delete group.reason;
  else group.reason = previousReason;
}

async function stageProposal(
  state: DreamToolState,
  input: DreamRunInput,
  run: DreamToolRunState,
  args: Record<string, unknown>,
  operations: readonly BundleOperationInput[],
  fallbackSummary: string,
  reason: string | undefined,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; no more proposals can be staged.", true);
  }
  const service = state.proposals;
  if (service === undefined) return proposalServiceError();
  const bundleArg = optionalBundleArg(args.bundle);
  if (isErrorBox(bundleArg)) return textResult(bundleArg.error, true);
  const summaryArg = optionalSummaryArg(args.summary);
  if (isErrorBox(summaryArg)) return textResult(summaryArg.error, true);

  let key = bundleArg;
  if (key === undefined) {
    do {
      key = `proposal-${run.nextGroupNumber}`;
      run.nextGroupNumber += 1;
    } while (run.groups.has(key));
  }
  let group = run.groups.get(key);
  const created = group === undefined;
  let previousSummary: string | undefined;
  let previousReason: string | undefined;
  if (group === undefined) {
    group = {
      key,
      summary: summaryArg ?? fallbackSummary,
      ...(reason === undefined ? {} : { reason }),
      operations: [],
    };
    run.groups.set(key, group);
    run.groupOrder.push(key);
  } else {
    previousSummary = group.summary;
    previousReason = group.reason;
    if (summaryArg !== undefined) group.summary = summaryArg;
    if (group.reason === undefined && reason !== undefined) group.reason = reason;
  }

  for (const operation of operations) group.operations.push(operation);
  const revert = (): void => {
    revertStagedGroup(run, group, created, operations.length, previousSummary, previousReason);
  };
  let validation: Awaited<ReturnType<DreamProposalService["validate"]>>;
  try {
    validation = await service.validate({
      summary: group.summary,
      ...(group.reason === undefined ? {} : { reason: group.reason }),
      operations: group.operations,
    });
  } catch (error) {
    revert();
    return textResult(
      `Proposal refused [E_MEMORY_UNAVAILABLE] in bundle "${group.key}": ${error instanceof Error ? error.message : String(error)}. Nothing was staged.`,
      true,
    );
  }
  if (!validation.ok) {
    revert();
    return textResult(
      `Proposal refused [${validation.code}] in bundle "${group.key}": ${validation.message}${validation.message.includes("Nothing was") ? "" : " Nothing was staged."}`,
      true,
    );
  }
  const documentedFailure = await documentedProposalFailure(input, validation.value.operations, {
    mode: "stage",
    key: group.key,
  });
  if (documentedFailure !== undefined) {
    revert();
    return textResult(documentedFailure, true);
  }
  const conflict = findProposalBundleConflict(input, group.summary, validation.value.operations);
  if (conflict !== undefined) {
    revert();
    return textResult(
      `Proposal refused [E_STALE] in bundle "${group.key}": ${proposalBundleConflictReason(conflict)}. Nothing was staged.`,
      true,
    );
  }
  return [
    `Staged ${operations.length} operation(s) in bundle "${group.key}" (${group.operations.length} total).`,
    `Summary: ${group.summary}`,
    `Preflight validation passed. Call ${DREAM_PROPOSAL_TOOL_NAMES.validateProposal} to review or ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} to persist all staged bundles as pending.`,
  ].join("\n");
}

async function validateProposal(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  const service = state.proposals;
  if (service === undefined) return proposalServiceError();
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; validation is no longer needed.", true);
  }
  if (run.groupOrder.length === 0) {
    return textResult(
      `No proposals are staged. Stage one with ${DREAM_PROPOSAL_TOOL_NAMES.proposeUpsert} or another proposal tool, or call ${DREAM_PROPOSAL_TOOL_NAMES.finishDream} with a report for a report-only dream.`,
      true,
    );
  }
  const bundleArg = optionalBundleArg(args.bundle);
  if (isErrorBox(bundleArg)) return textResult(bundleArg.error, true);
  let keys = [...run.groupOrder];
  if (bundleArg !== undefined) {
    if (!run.groups.has(bundleArg)) {
      return textResult(
        `No staged bundle named "${bundleArg}". Staged bundles: ${run.groupOrder.join(", ")}.`,
        true,
      );
    }
    keys = [bundleArg];
  }
  const failures: string[] = [];
  const successes: string[] = [];
  for (const key of keys) {
    const group = run.groups.get(key);
    if (group === undefined) continue;
    const validation = await service.validate({
      summary: group.summary,
      ...(group.reason === undefined ? {} : { reason: group.reason }),
      operations: group.operations,
    });
    if (!validation.ok) {
      failures.push(`[${validation.code}] bundle "${key}": ${validation.message}`);
      continue;
    }
    const documentedFailure = await documentedProposalFailure(input, validation.value.operations, {
      mode: "report",
      key,
    });
    if (documentedFailure !== undefined) {
      failures.push(documentedFailure);
      continue;
    }
    const conflict = findProposalBundleConflict(input, group.summary, validation.value.operations);
    if (conflict !== undefined) {
      failures.push(`[E_STALE] bundle "${key}": ${proposalBundleConflictReason(conflict)}.`);
      continue;
    }
    successes.push(
      `bundle "${key}" (${validation.value.operations.length} operation(s)): ${group.summary}`,
    );
    for (const [index, operation] of validation.value.operations.entries()) {
      successes.push(`  ${describeBundleOperation(operation, index)}`);
    }
  }
  if (failures.length > 0) {
    return textResult(`Proposal validation failed:\n${failures.join("\n")}`, true);
  }
  return textResult(
    [`Proposal validation passed for ${keys.length} bundle(s):`, ...successes].join("\n"),
  );
}

/** A profile-only bundle whose single upsert is the persona document applies directly (ADR-0070). */
function isProfileDocumentAutoApplyBundle(operations: readonly BundleOperationInput[]): boolean {
  if (operations.length === 0) return false;
  let upserts = 0;
  for (const operation of operations) {
    if (operation.action !== "upsert" && operation.action !== "delete") return false;
    if (operation.scope !== "profile") return false;
    if (operation.action === "upsert") {
      upserts += 1;
      if (operation.name.trim() !== PROFILE_DOCUMENT_NAME) return false;
    }
  }
  return upserts === 1;
}

async function finishDream(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult(
      "Dream already finished in this run; the final report and staged bundles were already recorded.",
      true,
    );
  }
  const service = state.proposals;
  if (service === undefined) return proposalServiceError();
  const reportArg = requireRawArg(args.report, "report");
  if (isErrorBox(reportArg)) return textResult(reportArg.error, true);
  const report = reportArg.trim();
  if (report === "") return textResult("report must be non-empty.", true);
  if (report.length > DREAM_MAX_REPORT_CHARS) {
    return textResult(`report must be <=${DREAM_MAX_REPORT_CHARS} characters.`, true);
  }
  const complaintsArg = parseWorkModeComplaints(args.workModeComplaints);
  if (isErrorBox(complaintsArg)) return textResult(complaintsArg.error, true);
  const workModeComplaints = complaintsArg;
  const failures: string[] = [];
  for (const key of run.groupOrder) {
    const group = run.groups.get(key);
    if (group === undefined) continue;
    const validation = await service.validate({
      summary: group.summary,
      ...(group.reason === undefined ? {} : { reason: group.reason }),
      operations: group.operations,
    });
    if (!validation.ok) {
      failures.push(`[${validation.code}] bundle "${key}": ${validation.message}`);
      continue;
    }
    const documentedFailure = await documentedProposalFailure(input, validation.value.operations, {
      mode: "report",
      key,
    });
    if (documentedFailure !== undefined) {
      failures.push(documentedFailure);
      continue;
    }
    const conflict = findProposalBundleConflict(input, group.summary, validation.value.operations);
    if (conflict !== undefined) {
      failures.push(`[E_STALE] bundle "${key}": ${proposalBundleConflictReason(conflict)}.`);
    }
  }
  if (failures.length > 0) {
    return textResult(
      `Cannot finish dream: proposal validation failed; no new bundles were saved.\n${failures.join("\n")}`,
      true,
    );
  }
  const bundles: ProposalBundle[] = [];
  const appliedDirect: Array<{ summary: string; operationCount: number }> = [];
  for (const key of [...run.groupOrder]) {
    const group = run.groups.get(key);
    if (group === undefined) continue;
    if (isProfileDocumentAutoApplyBundle(group.operations) && service.apply !== undefined) {
      const applied = await service.apply({
        summary: group.summary,
        ...(group.reason === undefined ? {} : { reason: group.reason }),
        operations: group.operations,
      });
      if (!applied.ok) {
        return textResult(
          `Could not apply profile document bundle "${key}" [${applied.code}]: ${applied.message}`,
          true,
        );
      }
      appliedDirect.push({ summary: group.summary, operationCount: group.operations.length });
      continue;
    }
    const saved = await service.create({
      summary: group.summary,
      ...(group.reason === undefined ? {} : { reason: group.reason }),
      operations: group.operations,
    });
    if (!saved.ok) {
      const partial =
        bundles.length === 0
          ? ""
          : ` ${bundles.length} earlier bundle(s) were already saved as pending: ${bundles.map((bundle) => bundle.id).join(", ")}.`;
      return textResult(
        `Could not save pending bundle "${key}" [${saved.code}]: ${saved.message}${partial}`,
        true,
      );
    }
    bundles.push(saved.value);
  }
  run.groups.clear();
  run.groupOrder.splice(0, run.groupOrder.length);
  run.finished = { report, bundles, workModeComplaints };
  const bundleLines =
    bundles.length === 0 && appliedDirect.length === 0
      ? ["No proposal bundles were staged."]
      : bundles.map(
          (bundle) =>
            `- ${bundle.id}: ${bundle.summary} (${bundle.operations.length} operation(s))`,
        );
  const appliedLines = appliedDirect.map(
    (entry) => `- ${entry.summary} (${entry.operationCount} operation(s))`,
  );
  const closingLine =
    appliedDirect.length === 0
      ? "These bundles stay pending until the user confirms them; nothing was applied."
      : bundles.length === 0
        ? "The profile document bundle was applied directly; nothing is waiting for review."
        : "The profile document bundle was applied directly; the other bundles stay pending until the user confirms them.";
  return textResult(
    [
      `Dream finished. Final report recorded (${report.length} characters).`,
      ...(workModeComplaints.length === 0
        ? []
        : [`Work-mode complaints recorded (${workModeComplaints.length}).`]),
      `Pending proposal bundles (${bundles.length}):`,
      ...bundleLines,
      ...(appliedDirect.length === 0
        ? []
        : ["Applied directly (profile document):", ...appliedLines]),
      closingLine,
    ].join("\n"),
    false,
    { terminate: true },
  );
}

async function withdrawProposal(
  state: DreamToolState,
  _input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult(
      "Dream already finished in this run; no staged bundles remain to withdraw.",
      true,
    );
  }
  const bundleArg = optionalBundleArg(args.bundle);
  if (isErrorBox(bundleArg)) return textResult(bundleArg.error, true);
  let idArg: string | undefined;
  if (args.id !== undefined && args.id !== null) {
    if (typeof args.id !== "string") {
      return textResult("id must be a string when present.", true);
    }
    const trimmed = args.id.trim();
    if (trimmed === "") return textResult("id must be non-empty when provided.", true);
    idArg = trimmed;
  }
  if ((bundleArg === undefined) === (idArg === undefined)) {
    return textResult(
      "Withdrawal requires exactly one of bundle (a staged bundle name) or id (a persisted pending bundle id).",
      true,
    );
  }
  const reasonArg = optionalReasonArg(args.reason, "withdrawal");
  if (isErrorBox(reasonArg)) return textResult(reasonArg.error, true);
  if (bundleArg !== undefined) {
    const group = run.groups.get(bundleArg);
    if (group === undefined) {
      return textResult(
        `No staged bundle named "${bundleArg}". Staged bundles: ${run.groupOrder.length === 0 ? "(none)" : run.groupOrder.join(", ")}. Use id=<pending bundle id> to withdraw a persisted pending bundle.`,
        true,
      );
    }
    run.groups.delete(bundleArg);
    const index = run.groupOrder.indexOf(bundleArg);
    if (index >= 0) run.groupOrder.splice(index, 1);
    return textResult(
      `Withdrew staged proposal bundle "${bundleArg}" (${group.operations.length} operation(s)); nothing was staged or saved.`,
    );
  }
  const service = state.proposals;
  if (service === undefined) return proposalServiceError();
  const withdrawn = await service.withdraw(
    idArg as string,
    reasonArg === undefined ? undefined : { reason: reasonArg },
  );
  if (!withdrawn.ok) {
    return textResult(`Withdraw refused [${withdrawn.code}]: ${withdrawn.message}`, true);
  }
  return textResult(
    `Withdrew pending proposal bundle "${withdrawn.value.id}" (${withdrawn.value.operations.length} operation(s)); it is no longer pending and nothing was applied.`,
  );
}

async function proposeUpsert(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; no more proposals can be staged.", true);
  }
  const scope = readEntryScope(args, "scope", "domain");
  if (isErrorBox(scope)) return textResult(scope.error, true);
  const category = requireTrimmedArg(args.category, "category");
  if (isErrorBox(category)) return textResult(category.error, true);
  if (!isMemoryCategory(category)) {
    return textResult(
      `Proposal refused [E_INVALID]: unknown entry category "${category}"; allowed: ${MEMORY_CATEGORIES.join(", ")}.`,
      true,
    );
  }
  const name = requireTrimmedArg(args.name, "name");
  if (isErrorBox(name)) return textResult(name.error, true);
  const description = requireTrimmedArg(args.description, "description");
  if (isErrorBox(description)) return textResult(description.error, true);
  const content = requireRawArg(args.content, "content");
  if (isErrorBox(content)) return textResult(content.error, true);
  const reason = optionalReasonArg(args.reason, "operation");
  if (isErrorBox(reason)) return textResult(reason.error, true);
  const typedCategory = category as MemoryCategory;
  const operation: BundleOperationInput = {
    action: "upsert",
    scope: scope.scope,
    ...(scope.domain === undefined ? {} : { domain: scope.domain }),
    category: typedCategory,
    name,
    description,
    content,
    ...(reason === undefined ? {} : { reason }),
  };
  return stageProposal(
    state,
    input,
    run,
    args,
    [operation],
    `Upsert ${scope.location}:${name}`,
    reason,
  );
}

async function proposeDelete(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; no more proposals can be staged.", true);
  }
  const scope = readEntryScope(args, "scope", "domain");
  if (isErrorBox(scope)) return textResult(scope.error, true);
  const name = requireTrimmedArg(args.name, "name");
  if (isErrorBox(name)) return textResult(name.error, true);
  const reason = optionalReasonArg(args.reason, "operation");
  if (isErrorBox(reason)) return textResult(reason.error, true);
  const operation: BundleOperationInput = {
    action: "delete",
    scope: scope.scope,
    ...(scope.domain === undefined ? {} : { domain: scope.domain }),
    name,
    ...(reason === undefined ? {} : { reason }),
  };
  return stageProposal(
    state,
    input,
    run,
    args,
    [operation],
    `Delete ${scope.location}:${name}`,
    reason,
  );
}

async function proposeMerge(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; no more proposals can be staged.", true);
  }
  const scope = readEntryScope(args, "scope", "domain");
  if (isErrorBox(scope)) return textResult(scope.error, true);
  const category = requireTrimmedArg(args.category, "category");
  if (isErrorBox(category)) return textResult(category.error, true);
  if (!isMemoryCategory(category)) {
    return textResult(
      `Proposal refused [E_INVALID]: unknown entry category "${category}"; allowed: ${MEMORY_CATEGORIES.join(", ")}.`,
      true,
    );
  }
  const name = requireTrimmedArg(args.name, "name");
  if (isErrorBox(name)) return textResult(name.error, true);
  const description = requireTrimmedArg(args.description, "description");
  if (isErrorBox(description)) return textResult(description.error, true);
  const content = requireRawArg(args.content, "content");
  if (isErrorBox(content)) return textResult(content.error, true);
  const removeArg = args.remove;
  if (!Array.isArray(removeArg)) {
    return textResult(
      "Proposal refused [E_INVALID]: remove must be a non-empty array of entry names to delete after the merge.",
      true,
    );
  }
  const remove: string[] = [];
  for (const raw of removeArg) {
    if (typeof raw !== "string") {
      return textResult(
        "Proposal refused [E_INVALID]: remove must be a non-empty array of entry names to delete after the merge.",
        true,
      );
    }
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    if (trimmed === name) {
      return textResult(
        `Proposal refused [E_INVALID]: remove must not include the merged entry name "${name}".`,
        true,
      );
    }
    if (!remove.includes(trimmed)) remove.push(trimmed);
  }
  if (remove.length === 0) {
    return textResult(
      "Proposal refused [E_INVALID]: remove must name at least one entry to delete after the merge.",
      true,
    );
  }
  const reason = optionalReasonArg(args.reason, "operation");
  if (isErrorBox(reason)) return textResult(reason.error, true);
  const typedCategory = category as MemoryCategory;
  const scopeFields =
    scope.scope === "global"
      ? { scope: "global" as const }
      : scope.scope === "profile"
        ? { scope: "profile" as const }
        : {
            scope: "domain" as const,
            ...(scope.domain === undefined ? {} : { domain: scope.domain }),
          };
  const operations: BundleOperationInput[] = [
    {
      action: "upsert",
      ...scopeFields,
      category: typedCategory,
      name,
      description,
      content,
      ...(reason === undefined ? {} : { reason }),
    },
    ...remove.map(
      (removed): BundleOperationInput => ({
        action: "delete",
        ...scopeFields,
        name: removed,
        ...(reason === undefined ? {} : { reason }),
      }),
    ),
  ];
  return stageProposal(
    state,
    input,
    run,
    args,
    operations,
    `Merge ${remove.join(", ")} into ${name}`,
    reason,
  );
}

async function proposeMove(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; no more proposals can be staged.", true);
  }
  const fromScope = readEntryScope(args, "fromScope", "fromDomain");
  if (isErrorBox(fromScope)) return textResult(fromScope.error, true);
  const toScope = readEntryScope(args, "toScope", "toDomain");
  if (isErrorBox(toScope)) return textResult(toScope.error, true);
  const name = requireTrimmedArg(args.name, "name");
  if (isErrorBox(name)) return textResult(name.error, true);
  const reason = optionalReasonArg(args.reason, "operation");
  if (isErrorBox(reason)) return textResult(reason.error, true);
  const sourceLibrary = input.libraries.find((library) => library.location === fromScope.location);
  if (sourceLibrary === undefined) {
    return textResult(
      `Proposal refused [E_INVALID]: move source location "${fromScope.location}" is not accessible in this round (only active libraries are readable). Check ${DREAM_TOOL_NAMES.listDomains} and ${DREAM_TOOL_NAMES.projectContext}.`,
      true,
    );
  }
  const source = sourceLibrary.entries.find((entry) => entry.name === name);
  if (source === undefined) {
    const available = sourceLibrary.entries.slice(0, 10).map((entry) => entry.name);
    return textResult(
      `Proposal refused [E_CONFLICT]: move source entry "${name}" was not found in ${fromScope.location}.${available.length === 0 ? " The library is empty." : ` Existing entries: ${available.join(", ")}${sourceLibrary.entries.length > available.length ? ", ..." : ""}.`}`,
      true,
    );
  }
  let category: MemoryCategory = source.category;
  if (args.category !== undefined && args.category !== null) {
    const parsedCategory = requireTrimmedArg(args.category, "category");
    if (isErrorBox(parsedCategory)) return textResult(parsedCategory.error, true);
    if (!isMemoryCategory(parsedCategory)) {
      return textResult(
        `Proposal refused [E_INVALID]: unknown entry category "${parsedCategory}"; allowed: ${MEMORY_CATEGORIES.join(", ")}.`,
        true,
      );
    }
    category = parsedCategory;
  }
  let description = source.description;
  if (args.description !== undefined && args.description !== null) {
    const parsedDescription = requireTrimmedArg(args.description, "description");
    if (isErrorBox(parsedDescription)) return textResult(parsedDescription.error, true);
    description = parsedDescription;
  }
  let content = source.body;
  if (args.content !== undefined && args.content !== null) {
    const parsedContent = requireRawArg(args.content, "content");
    if (isErrorBox(parsedContent)) return textResult(parsedContent.error, true);
    content = parsedContent;
  }
  const operations: BundleOperationInput[] = [
    {
      action: "delete",
      scope: fromScope.scope,
      ...(fromScope.domain === undefined ? {} : { domain: fromScope.domain }),
      name,
      ...(reason === undefined ? {} : { reason }),
    },
    {
      action: "upsert",
      scope: toScope.scope,
      ...(toScope.domain === undefined ? {} : { domain: toScope.domain }),
      category,
      name,
      description,
      content,
      ...(reason === undefined ? {} : { reason }),
    },
  ];
  return stageProposal(
    state,
    input,
    run,
    args,
    operations,
    `Move ${name} from ${fromScope.location} to ${toScope.location}`,
    reason,
  );
}

async function proposeCreateDomain(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; no more proposals can be staged.", true);
  }
  const name = requireTrimmedArg(args.name, "name");
  if (isErrorBox(name)) return textResult(name.error, true);
  const description = requireTrimmedArg(args.description, "description");
  if (isErrorBox(description)) return textResult(description.error, true);
  const reason = optionalReasonArg(args.reason, "operation");
  if (isErrorBox(reason)) return textResult(reason.error, true);
  const operation: BundleOperationInput = {
    action: "create_domain",
    name,
    description,
    ...(reason === undefined ? {} : { reason }),
  };
  return stageProposal(
    state,
    input,
    run,
    args,
    [operation],
    `Create shared domain ${name}`,
    reason,
  );
}

async function proposeUpdateDomain(
  state: DreamToolState,
  input: DreamRunInput,
  args: Record<string, unknown>,
  run: DreamToolRunState,
): Promise<string | TextToolResult> {
  if (run.finished !== undefined) {
    return textResult("Dream already finished in this run; no more proposals can be staged.", true);
  }
  const name = requireTrimmedArg(args.name, "name");
  if (isErrorBox(name)) return textResult(name.error, true);
  const description = requireTrimmedArg(args.description, "description");
  if (isErrorBox(description)) return textResult(description.error, true);
  const reason = optionalReasonArg(args.reason, "operation");
  if (isErrorBox(reason)) return textResult(reason.error, true);
  const operation: BundleOperationInput = {
    action: "update_domain",
    name,
    description,
    ...(reason === undefined ? {} : { reason }),
  };
  return stageProposal(
    state,
    input,
    run,
    args,
    [operation],
    `Update shared domain ${name}`,
    reason,
  );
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
      withInput(state, (input) => listDomains(input)),
    ),
    tool(
      DREAM_TOOL_NAMES.projectContext,
      "Show the current dream project key and root, active domains, defined shared domains, configured character limits, scan-window boundary (record count, earliest/latest capture time and id, outside-window count), deterministic findings (duplicates, similar, never-used, stale, over-budget), capture totals, last dream checkpoint and last finished dream outcome/error. Read-only.",
      Type.Object({}),
      withInput(state, (input) => projectContext(input)),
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
      withInput(state, (input, args) => searchMemories(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readMemory,
      "Read one accessible memory entry by exact name and location (profile, global, self, or an active shared domain), returning full body and metadata. Read-only.",
      Type.Object({ location: Type.String(), name: Type.String() }),
      withInput(state, (input, args) => readMemory(input, args)),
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
      withInput(state, (input, args) => searchCaptures(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readCapture,
      "Read one T0 capture record in full by id, including records outside this round's scan window. Read-only.",
      Type.Object({ id: Type.String() }),
      withInput(state, (input, args) => readCapture(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.listCandidates,
      "List provisional dream candidates (pending or refused), persisted proposal bundles (pending or refused, with summary and signature), recent sanitized user rejections and policy refusals (rejected/refused with signature, target, code and note), and quarantine records to avoid duplicate or previously rejected/refused proposals, with status filtering and pagination. Read-only.",
      Type.Object({
        status: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => listCandidates(input, args)),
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
      withInput(state, (input, args) => findDuplicates(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.memoryStats,
      "Report per-library entry counts, index usage, injection/read/list totals, never-used and stale entries, and domain coverage. Read-only.",
      Type.Object({}),
      withInput(state, (input) => memoryStats(input)),
    ),
    tool(
      DREAM_TOOL_NAMES.searchDocs,
      "Search the current project's README*.md, AGENTS.md and docs/**/*.md files (including ADRs) and the user's instruction files (agent AGENTS.md, its parent AGENTS.md and the extra context directory) read-only by keyword, with paginated line hits. This tool does not read the LLM wiki vault; check it, repository docs and user instruction files before proposing documented facts.",
      Type.Object({
        query: Type.String(),
        limit: Type.Optional(Type.Number()),
        offset: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => searchDocs(input, args)),
    ),
    tool(
      DREAM_TOOL_NAMES.readDoc,
      "Read a project-root README*.md, AGENTS.md or docs/**/*.md file, or a user instruction file the search tool lists (absolute path under the agent instruction roots), read-only with line numbers and offset/limit paging. This tool does not read the LLM wiki vault.",
      Type.Object({
        path: Type.String(),
        offset: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      }),
      withInput(state, (input, args) => readDoc(input, args)),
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
      withInput(
        state,
        (input, args, run) => proposeUpsert(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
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
      withInput(
        state,
        (input, args, run) => proposeDelete(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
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
      withInput(
        state,
        (input, args, run) => proposeMerge(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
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
      withInput(
        state,
        (input, args, run) => proposeMove(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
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
      withInput(
        state,
        (input, args, run) => proposeCreateDomain(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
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
      withInput(
        state,
        (input, args, run) => proposeUpdateDomain(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.withdrawProposal,
      "Withdraw one whole dream-owned proposal: pass bundle=<staged bundle name> to drop a staged bundle before finish, or id=<pending bundle id> to withdraw a persisted pending bundle from an earlier round. Whole-bundle only; records the decision as withdrawn (distinct from user rejection or policy refusal) and never applies memory or config. Optional reason is stored as the decision note.",
      Type.Object({
        bundle: Type.Optional(Type.String()),
        id: Type.Optional(Type.String()),
        reason: Type.Optional(Type.String()),
      }),
      withInput(
        state,
        (input, args, run) => withdrawProposal(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.validateProposal,
      "Dry-run validate one staged bundle by name, or every staged bundle when bundle is omitted. Reports normalized execution order and actionable refusal errors, including existing-bundle conflicts; does not stage or apply bundles (unsafe text validation may record quarantine evidence).",
      Type.Object({ bundle: Type.Optional(Type.String()) }),
      withInput(
        state,
        (input, args, run) => validateProposal(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
    ),
    tool(
      DREAM_PROPOSAL_TOOL_NAMES.finishDream,
      "Finish the dream run: validate all staged bundles, persist them as pending transactional bundles, record the final report (and optional workModeComplaints about workflow friction for the user's plugin maintenance; never stored as memory), and return the bundle ids. Nothing is applied until the user confirms.",
      Type.Object({
        report: Type.String(),
        workModeComplaints: Type.Optional(Type.Array(Type.String())),
      }),
      withInput(
        state,
        (input, args, run) => finishDream(state, input, args, run),
        PROPOSAL_TOOL_OPTIONS,
      ),
    ),
  ];
  return {
    extension: { name: "pi-dual-mem-dream", tools },
    tools,
  };
}
